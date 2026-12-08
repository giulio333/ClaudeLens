// IPC: terminal and remote (local and SSH PTYs, the remote Lens).

import { ipcMain } from 'electron';
import { join } from 'path';
import os from 'os';
import { mkdtempSync, rmSync } from 'fs';

import { claudelensDir } from '../modules/claudelens-dir';
import {
  createTerminal,
  writeTerminal,
  resizeTerminal,
  killTerminal,
  reserveTerminalResume,
  resolveClaudeCommand,
} from '../modules/terminal-manager';
import {
  deleteRemoteHost,
  findRemoteHost,
  readRemoteHosts,
  saveRemoteHost,
} from '../modules/remote-hosts-store';
import {
  buildRemoteCommand,
  buildSshArgs,
  controlPathFor,
  createExitMarkerScanner,
  createLaunchMarkerScanner,
  remoteExitCode,
  sshCommand,
} from '../modules/remote-ssh';
import { RemoteLens, type LensSpawner } from '../modules/remote-lens';
import type { RemoteHostInput, RemoteLaunchMode } from '../shared/remote-host';
import { isValidSessionId } from '../utils';
import { claudeEnv, err, handleIpc, ok } from './kit';
import { releaseChatSession } from './chat';

// ─── Remote hosts (#242) ──────────────────────────────────────────────────────
//
// The terminal pane pointed at another machine: the same PTY and the same
// `terminal:data`/`write`/`resize`/`kill`/`exit` channels as above, with the
// system `ssh` as the process instead of a local `claude` (modules/remote-ssh.ts
// says why, and how the command is quoted). Kept apart from `terminal:create` on
// purpose — the local path is not rewired for a layer an upstream "attach to a
// remote session" would retire (anthropics/claude-code#87190). The session runs
// on the host: its registry and transcript are there, so nothing local (Lens,
// Mission Control, the session lists) sees it, and the renderer says so.

// Resolved per call: a dev build points the state directory elsewhere at startup.
const remoteHostsFile = () => join(claudelensDir(), 'remote-hosts.json');

// ─── Remote Lens (#294) ───────────────────────────────────────────────────────
//
// Lens and Mission Control for the session a remote pane runs: its registry
// entry and its transcript are on the host, so a second channel reads them
// (modules/remote-lens.ts, remote-watch.ts) and the rows reach the renderer
// from memory — nothing of another machine's work is written here. One reading
// per pane, keyed by the pane's terminal id, gone when the pane is.

const remoteLenses = new Map<string, RemoteLens>();
// The private directories holding each pane's ssh control socket, removed with
// the pane and, failing that, at quit.
const controlDirs = new Set<string>();

function openControlDir(): { dir: string; path: string | undefined } | null {
  if (process.platform === 'win32') return null;
  try {
    // mkdtemp creates the directory 0700: nobody else can reach the socket.
    const dir = mkdtempSync(join(os.tmpdir(), 'cl-'));
    const path = controlPathFor(dir) ?? undefined;
    if (!path) {
      rmSync(dir, { recursive: true, force: true });
      return null;
    }
    controlDirs.add(dir);
    return { dir, path };
  } catch {
    return null;
  }
}

export function closeAllControlDirs(): void {
  for (const dir of [...controlDirs]) closeControlDir(dir);
}

function closeControlDir(dir: string): void {
  controlDirs.delete(dir);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Left in the temp dir; the OS clears it.
  }
}

// The channel runs in a PTY of its own so that ssh, when it cannot ride the
// pane's socket, has somewhere to ask for a password; the Lens shows the
// question and types the answer back.
const spawnLensChannel: LensSpawner = (args, handlers) => {
  const { id } = createTerminal(
    { cwd: os.homedir(), command: sshCommand(), args, env: process.env, cols: 200, rows: 24 },
    { onData: handlers.onData, onExit: handlers.onExit }
  );
  return { write: data => writeTerminal(id, data), kill: () => killTerminal(id) };
};

export function registerTerminalIpc(): void {
  // ─── Embedded terminal IPC ────────────────────────────────────────────────────
  //
  // Runs the *interactive* `claude` CLI in a PTY (terminal-manager.ts) — the
  // heavy-use path that bills against the subscription's usage limits, unlike the
  // SDK chat above which draws from the separate Agent SDK monthly credit. The
  // renderer's xterm is a dumb pipe: keystrokes down `terminal:write`, raw output
  // up `terminal:data`, per-terminal id so views never cross streams.

  ipcMain.handle(
    'terminal:create',
    async (
      event,
      opts: {
        cwd: string;
        resumeSessionId?: string;
        attachJobId?: string;
        cols?: number;
        rows?: number;
      }
    ) => {
      let releaseResume: (() => void) | undefined;
      try {
        const { existsSync, statSync } = await import('fs');
        const cwd = opts?.cwd;
        if (!cwd || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
          return err(
            `Project directory not found on disk: ${cwd}. The project may have been moved or deleted.`
          );
        }
        if (opts.resumeSessionId && !isValidSessionId(opts.resumeSessionId)) {
          return err(new Error('Invalid session id.'));
        }
        // Background-agent job id (short hex from ~/.claude/jobs/<id>). Validated
        // before it reaches the shell since attach passes it as a CLI arg.
        if (opts.attachJobId && !/^[a-zA-Z0-9_-]{1,64}$/.test(opts.attachJobId)) {
          return err(new Error('Invalid agent id.'));
        }
        if (opts.resumeSessionId && !opts.attachJobId) {
          releaseResume = await reserveTerminalResume(opts.resumeSessionId);
        }

        // Mutual exclusion: a terminal `claude --resume` and the SDK chat must not
        // both write the same <id>.jsonl. If an SDK chat session is live, dispose it
        // before spawning the PTY (both persist to the same transcript file).
        releaseChatSession('Session moved to the terminal.');

        const send = (channel: string, ...args: unknown[]) => {
          if (!event.sender.isDestroyed()) event.sender.send(channel, ...args);
        };
        // On Windows this routes through cmd.exe to launch the claude.cmd shim (see
        // resolveClaudeCommand). Both ids are validated above, so they are safe to
        // pass through the shell.
        //
        // `attachJobId` means the row is a *live* background agent: `claude --resume`
        // is rejected by the CLI while a session runs as a bg agent, so we `claude
        // attach <id>` into the live worker instead. A stopped/done agent (or a plain
        // session) carries only `resumeSessionId` and reopens with `--resume`.
        const cliArgs = opts.attachJobId
          ? ['attach', opts.attachJobId]
          : opts.resumeSessionId
            ? ['--resume', opts.resumeSessionId]
            : [];
        const { command, args } = resolveClaudeCommand(cliArgs);
        const { id, pid } = createTerminal(
          {
            cwd,
            command,
            args,
            env: claudeEnv(),
            cols: opts.cols,
            rows: opts.rows,
          },
          {
            onData: data => send('terminal:data', id, data),
            onExit: exitCode => {
              releaseResume?.();
              send('terminal:exit', id, exitCode);
            },
          }
        );
        return ok({ id, pid });
      } catch (e) {
        releaseResume?.();
        return err(e);
      }
    }
  );

  ipcMain.handle('terminal:write', async (_event, id: string, data: string) => {
    writeTerminal(id, data);
    return ok(null);
  });

  ipcMain.handle('terminal:resize', async (_event, id: string, cols: number, rows: number) => {
    resizeTerminal(id, cols, rows);
    return ok(null);
  });

  ipcMain.handle('terminal:kill', async (_event, id: string) => {
    killTerminal(id);
    return ok(null);
  });

  handleIpc('remote:listHosts', async () => {
    return readRemoteHosts(remoteHostsFile());
  });

  handleIpc('remote:saveHost', async (input: RemoteHostInput) => {
    return saveRemoteHost(remoteHostsFile(), input);
  });

  handleIpc('remote:deleteHost', async (id: string) => {
    deleteRemoteHost(remoteHostsFile(), id);
    return null;
  });

  ipcMain.handle(
    'terminal:createRemote',
    async (
      event,
      opts: {
        hostId: string;
        mode: RemoteLaunchMode;
        dir?: string;
        /** The oldest Claude Code the host may run (`remoteMinClaudeCodeVersion`
         *  in package.json — not `claudeCodeVersion`, which moves every release). */
        minVersion?: string;
        cols?: number;
        rows?: number;
      }
    ) => {
      try {
        const host = findRemoteHost(remoteHostsFile(), opts?.hostId);
        if (!host) return err('That remote host is no longer saved.');
        if (opts.mode !== 'claude' && opts.mode !== 'update') return err('Unknown remote launch.');
        // Throws on a folder or a version the script could not carry safely. The
        // host's system decides the script: POSIX sh, or PowerShell on Windows.
        const remoteCommand = buildRemoteCommand(host.os ?? 'posix', {
          mode: opts.mode,
          dir: opts.dir,
          minVersion: opts.minVersion,
        });
        const send = (channel: string, ...args: unknown[]) => {
          if (!event.sender.isDestroyed()) event.sender.send(channel, ...args);
        };
        // A Windows host cannot hand its refusal codes back through ssh when a tty
        // is allocated, so the script also prints them as a marker (remote-ssh.ts).
        const marker = createExitMarkerScanner();
        // A session gets a Lens (#294): a second channel, opened once the connect
        // script says Claude Code is starting, riding this connection's control
        // socket where the client has one.
        const control = opts.mode === 'claude' ? openControlDir() : null;
        const launch = createLaunchMarkerScanner();
        let lens: RemoteLens | null = null;
        // The PTY's local cwd is irrelevant to the remote session; the home folder
        // always exists. The environment is the app's own: ssh forwards none of it
        // beyond TERM (and whatever `SendEnv` the user configured), so the host
        // runs on its own credentials and limits.
        const { id, pid } = createTerminal(
          {
            cwd: os.homedir(),
            command: sshCommand(),
            args: buildSshArgs(host, remoteCommand, control?.path),
            env: process.env,
            cols: opts.cols,
            rows: opts.rows,
          },
          {
            onData: data => {
              marker.feed(data);
              if (lens && !launch.launch()) {
                launch.feed(data);
                const launched = launch.launch();
                if (launched) lens.launched(launched);
              }
              send('terminal:data', id, data);
            },
            onExit: exitCode => {
              lens?.terminalExited();
              remoteLenses.delete(id);
              if (control) closeControlDir(control.dir);
              send('terminal:exit', id, remoteExitCode(exitCode, marker.code()));
            },
          }
        );
        if (opts.mode === 'claude' && opts.dir) {
          lens = new RemoteLens({
            terminalId: id,
            host,
            dir: opts.dir,
            controlPath: control?.path ?? null,
            spawn: spawnLensChannel,
            onChange: state => send('remote:lensState', state),
          });
          remoteLenses.set(id, lens);
        }
        return ok({ id, pid });
      } catch (e) {
        return err(e);
      }
    }
  );

  handleIpc('remote:getLensState', async (terminalId: string) => {
    return remoteLenses.get(terminalId)?.snapshot() ?? null;
  });

  ipcMain.handle('remote:answerLens', async (_event, terminalId: string, text: string) => {
    try {
      if (typeof text !== 'string' || text.length > 4096 || /[\r\n]/.test(text)) {
        return err('That answer cannot be sent.');
      }
      remoteLenses.get(terminalId)?.answer(text);
      return ok(null);
    } catch (e) {
      return err(e);
    }
  });

  handleIpc('remote:retryLens', async (terminalId: string) => {
    remoteLenses.get(terminalId)?.retry();
    return null;
  });
}

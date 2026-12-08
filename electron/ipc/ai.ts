// IPC: ai (one-shot runs and Notes insights).

import { ipcMain } from 'electron';
import { ChildProcess } from 'child_process';

import { buildAiRunArgs } from '../modules/claude-cli-args';
import { spawnClaude } from '../modules/claude-cli';
import { sdkExecutableOption } from '../modules/claude-executable';
import { AI_SETTINGS_KEY, normalizeAiSettings } from '../shared/ai-settings';
import { aiModelPrices, cancelInsight, runInsight, sdkQuery } from '../modules/ai-insights';
import { readPrefs } from '../modules/prefs-store';
import { IpcResult, PROJECTS_DIR, claudeEnv, err, handleIpc, ok } from './kit';

let currentAiProcess: ChildProcess | null = null;

export function stopAiRun(): void {
  currentAiProcess?.kill();
  currentAiProcess = null;
}

export function registerAiIpc(): void {
  ipcMain.handle(
    'ai:run',
    async (event, instruction: string, inputContent: string, projectPath: string) => {
      if (currentAiProcess) {
        currentAiProcess.kill();
        currentAiProcess = null;
      }

      const { existsSync, statSync } = await import('fs');
      if (!projectPath || !existsSync(projectPath) || !statSync(projectPath).isDirectory()) {
        return err(
          `Project directory not found on disk: ${projectPath}. The project may have been moved or deleted.`
        );
      }

      return new Promise<IpcResult<null>>(resolve => {
        // Guard every stream send: closing the window mid-run tears down the
        // webContents, and an unguarded `event.sender.send` then throws in main
        // (the process keeps streaming after the renderer is gone). Mirrors the
        // `send` guard in `launchSession` and the live-monitor watch.
        const send = (channel: string, ...args: unknown[]) => {
          if (!event.sender.isDestroyed()) event.sender.send(channel, ...args);
        };
        // execFile-style: nessuna shell, l'istruzione passa come positional
        // isolato dietro `--` — un'istruzione che inizia con `-` non può
        // iniettare flag (issue #90; cfr. agents:dispatchBg).
        const args = buildAiRunArgs(instruction);
        const proc = spawnClaude(args, {
          cwd: projectPath,
          env: claudeEnv(),
        });
        currentAiProcess = proc;

        if (inputContent) {
          proc.stdin?.write(inputContent);
        }
        proc.stdin?.end();

        proc.stdout?.on('data', (chunk: Buffer) => {
          send('ai:chunk', chunk.toString());
        });

        proc.stderr?.on('data', (chunk: Buffer) => {
          send('ai:error', chunk.toString());
        });

        proc.on('close', code => {
          currentAiProcess = null;
          if (code === 0 || code === null) {
            send('ai:done');
            resolve(ok(null));
          } else {
            send('ai:done');
            resolve(err(new Error(`Processo terminato con codice ${code}`)));
          }
        });

        proc.on('error', e => {
          currentAiProcess = null;
          const msg =
            (e as NodeJS.ErrnoException).code === 'ENOENT'
              ? `'claude' CLI not found in PATH.`
              : e.message;
          send('ai:error', msg);
          send('ai:done');
          resolve(err(new Error(msg)));
        });
      });
    }
  );

  ipcMain.handle('ai:stop', async () => {
    stopAiRun();
    return ok(null);
  });

  // Notes AI: one tool-less turn over a session's transcript (modules/ai-insights.ts).
  // The renderer sends the session id and the action; everything else is read here.
  handleIpc('ai:insight', async (sessionId: unknown, kind: unknown) => {
    return await runInsight(sessionId, kind, {
      query: sdkQuery,
      projectsDir: PROJECTS_DIR,
      readSettings: () => normalizeAiSettings(readPrefs()[AI_SETTINGS_KEY]),
      env: claudeEnv(),
      executable: () => sdkExecutableOption(),
    });
  });

  ipcMain.handle('ai:cancelInsight', async (_event, sessionId: unknown) => {
    cancelInsight(sessionId);
    return ok(null);
  });

  handleIpc('ai:catalog', async () => {
    return aiModelPrices();
  });
}

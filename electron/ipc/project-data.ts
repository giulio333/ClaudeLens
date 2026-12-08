// IPC: per-project data (cost, tasks, plans, workflows, teams).

import { calculateCostSummary, getProjectUsage, getPricingMeta } from '../modules/cost-tracker';
import { getProjectTasks } from '../modules/tasks-reader';
import { getProjectPlans, getUnlinkedPlans } from '../modules/plans-reader';
import { getProjectWorkflows, getWorkflowRun } from '../modules/workflows-reader';
import { getProjectTeams, getTeamDetail } from '../modules/teams-reader';
import { PROJECTS_DIR, TASKS_DIR, handleIpc, projectDir } from './kit';

export function registerProjectDataIpc(): void {
  handleIpc('cost:getSummary', async () => {
    const data = await calculateCostSummary(PROJECTS_DIR);
    return data;
  });

  handleIpc('cost:getPricingMeta', async () => {
    return getPricingMeta();
  });

  handleIpc('cost:getByProject', async (hash: string) => {
    const projectPath = projectDir(hash);
    const { usage, sessionCount, cost } = await getProjectUsage(projectPath);
    const result = {
      project: hash,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      cost,
      sessionsCount: sessionCount,
    };
    return result;
  });

  handleIpc('tasks:getByProject', async (hash: string) => {
    const projectPath = projectDir(hash);
    const groups = await getProjectTasks(projectPath, TASKS_DIR);
    return groups;
  });

  handleIpc('plans:getByProject', async (hash: string) => {
    const projectPath = projectDir(hash);
    const groups = await getProjectPlans(projectPath);
    return groups;
  });

  // Senza hash: "non collegato" è vero rispetto all'intera installazione, non al
  // progetto aperto (la cartella dei piani è globale).
  handleIpc('plans:getUnlinked', async () => {
    return await getUnlinkedPlans(PROJECTS_DIR);
  });

  handleIpc('workflows:getByProject', async (hash: string) => {
    const projectPath = projectDir(hash);
    const groups = await getProjectWorkflows(projectPath);
    return groups;
  });

  handleIpc('workflows:getRun', async (hash: string, sessionId: string, runId: string) => {
    const projectPath = projectDir(hash);
    const run = await getWorkflowRun(projectPath, sessionId, runId);
    return run;
  });

  handleIpc('teams:getByProject', async (hash: string) => {
    const projectPath = projectDir(hash);
    const teams = await getProjectTeams(projectPath);
    return teams;
  });

  handleIpc('teams:getDetail', async (hash: string, teamName: string) => {
    const projectPath = projectDir(hash);
    const detail = await getTeamDetail(projectPath, teamName);
    return detail;
  });
}

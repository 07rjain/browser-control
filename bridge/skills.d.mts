export interface DiscoveredSkill {
  name: string;
  description: string;
  path: string;
  directory: string;
  enabled: boolean;
}

export interface RemoteSkillEntry {
  name: string;
  enabled: boolean;
  path?: string;
}

export function skillsDirectory(sidebarHome: string): string;

export function parseSkillDocument(text: string): { name: string; description: string } | { error: string } | null;

export function discoverSkillsOnDisk(root: string): {
  skills: DiscoveredSkill[];
  errors: Array<{ path: string; message: string }>;
};

export function mergeSkillEnablement(skills: DiscoveredSkill[], remoteEntries: RemoteSkillEntry[]): DiscoveredSkill[];

export function remoteSkillEntries(result: { data?: Array<{ cwd?: string; skills?: unknown[] }> } | null | undefined): RemoteSkillEntry[];

export function renderSkillCatalog(enabledSkills: DiscoveredSkill[]): { text: string; hash: string };

export function readSkillInstructions(skills: DiscoveredSkill[], name: string, relativePath?: string): string;

export function readSkillReplay(skill: DiscoveredSkill): unknown;

export function readNamedSkillReplay(skills: DiscoveredSkill[], name: string): unknown;

export function readNamedSkillReplayRecord(skills: DiscoveredSkill[], name: string): { hash: string; replay: unknown; revision: number };

export function reviseSkillReplay(skills: DiscoveredSkill[], request: {
  name: string;
  revision: number;
  hash: string;
  oldLabel: string;
  label: string;
}): { revision: number };

export function writeNamedSkill(root: string, markdown: string, replay?: unknown): { name: string; description: string };

export function deleteNamedSkill(root: string, name: string): { name: string };

export function readSkillFile(skill: DiscoveredSkill, relativePath?: string): string;

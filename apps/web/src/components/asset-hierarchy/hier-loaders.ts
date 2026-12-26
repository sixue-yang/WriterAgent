/**
 * 单条资产获取辅助：后端没有 GET-by-id，从列表中按 id 查找。
 */
import {
  createLoreEntry,
  createTimelineEvent,
  deleteLoreEntry,
  deleteTimelineEvent,
  listCharacters,
  listForeshadows,
  listLoreEntries,
  listTimelineEvents,
  listVolumes,
  updateCharacter,
  updateForeshadow,
  updateLoreEntry,
  updateTimelineEvent,
  updateVolume
} from '@/lib/api/writer-agent-api';
import type { CharacterCard, Foreshadow, LoreEntry, TimelineEvent, Volume } from '@/types/workspace';

export async function getCharacter(projectId: string, characterId: string): Promise<CharacterCard> {
  const list = await listCharacters(projectId);
  const found = list.find((c) => c.id === characterId);
  if (!found) throw new Error('角色不存在');
  return found;
}

export async function getVolume(projectId: string, volumeId: string): Promise<Volume> {
  const list = await listVolumes(projectId);
  const found = list.find((v) => v.id === volumeId);
  if (!found) throw new Error('卷不存在');
  return found;
}

export async function getForeshadow(projectId: string, foreshadowId: string): Promise<Foreshadow> {
  const list = await listForeshadows(projectId);
  const found = list.find((f) => f.id === foreshadowId);
  if (!found) throw new Error('伏笔不存在');
  return found;
}

export async function getLoreEntry(projectId: string, entryId: string): Promise<LoreEntry> {
  const list = await listLoreEntries(projectId, { limit: 200 });
  const found = list.find((entry) => entry.id === entryId);
  if (!found) throw new Error('词条不存在');
  return found;
}

export async function getTimelineEvent(projectId: string, eventId: string): Promise<TimelineEvent> {
  const list = await listTimelineEvents(projectId);
  const found = list.find((event) => event.id === eventId);
  if (!found) throw new Error('时间线事件不存在');
  return found;
}

export {
  updateCharacter,
  updateVolume,
  updateForeshadow,
  listLoreEntries,
  createLoreEntry,
  updateLoreEntry,
  deleteLoreEntry,
  listTimelineEvents,
  createTimelineEvent,
  updateTimelineEvent,
  deleteTimelineEvent
};

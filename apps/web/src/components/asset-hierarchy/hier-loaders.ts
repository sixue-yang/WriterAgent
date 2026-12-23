/**
 * 单条资产获取辅助：后端没有 GET-by-id，从列表中按 id 查找。
 */
import {
  listCharacters,
  listForeshadows,
  listVolumes,
  updateCharacter,
  updateForeshadow,
  updateVolume
} from '@/lib/api/writer-agent-api';
import type { CharacterCard, Foreshadow, Volume } from '@/types/workspace';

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

export { updateCharacter, updateVolume, updateForeshadow };

'use client';

import { useEffect, useState } from 'react';
import { ArrowLeftRight, ArrowRight, Loader2, Network, Save, Trash2, X } from 'lucide-react';
import {
  createRelationship,
  deleteRelationship,
  getReadableErrorMessage,
  updateRelationship
} from '@/lib/api/writer-agent-api';
import { ESCAPE_PRIORITY, useModalEscape } from '@/lib/modal-escape-stack';
import { useToast } from '@/components/ui/toast';
import { useConfirmDanger } from '@/components/ui/confirm-dialog';
import type { CharacterCard, CharacterRelationship } from '@/types/workspace';

export const RELATIONSHIP_SELF_LOOP_COPY = '不能将角色与自己建立关系';

/** S-05 / UI-11 §5.1：网文高频人物关系预设清单 */
export const RELATIONSHIP_PRESETS: ReadonlyArray<string> = [
  '搭档',
  '宿敌',
  '死敌',
  '师徒',
  '盟友',
  '血亲',
  '恋人',
  '暗恋',
  '契约',
  '上下级',
  '债主与债户'
];

export type RelationshipDraftInput = {
  characterIdA: string;
  characterIdB: string;
  relType: string;
  description: string;
  tension: number;
  bidirectional: boolean;
};

export function validateRelationshipDraft(draft: RelationshipDraftInput): {
  valid: boolean;
  selfLoop: boolean;
  reason?: string;
} {
  if (!draft.characterIdA || !draft.characterIdB) {
    return { valid: false, selfLoop: false, reason: '请选择源角色与目标角色' };
  }
  if (draft.characterIdA === draft.characterIdB) {
    return { valid: false, selfLoop: true, reason: RELATIONSHIP_SELF_LOOP_COPY };
  }
  if (!draft.relType.trim()) {
    return { valid: false, selfLoop: false, reason: '请选择或输入关系类型' };
  }
  if (draft.tension < 1 || draft.tension > 5) {
    return { valid: false, selfLoop: false, reason: '张力强度需在 1～5 之间' };
  }
  return { valid: true, selfLoop: false };
}

type Props = {
  open: boolean;
  projectId: string;
  characters: CharacterCard[];
  editingRelationship?: CharacterRelationship | null;
  initialSourceId?: string | null;
  onClose: () => void;
  onSaved: () => void;
};

export function RelationshipModal({
  open,
  projectId,
  characters,
  editingRelationship,
  initialSourceId,
  onClose,
  onSaved
}: Props) {
  const { show } = useToast();
  const confirmDanger = useConfirmDanger();

  const [characterIdA, setCharacterIdA] = useState('');
  const [characterIdB, setCharacterIdB] = useState('');
  const [relType, setRelType] = useState('搭档');
  const [description, setDescription] = useState('');
  const [tension, setTension] = useState(3);
  const [bidirectional, setBidirectional] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  useEffect(() => {
    if (!open) return;
    setSubmitError('');
    setSaving(false);
    setDeleting(false);
    if (editingRelationship) {
      setCharacterIdA(editingRelationship.characterIdA);
      setCharacterIdB(editingRelationship.characterIdB);
      setRelType(editingRelationship.relLabel || editingRelationship.relType || '搭档');
      setDescription(editingRelationship.description || '');
      const rawTension = Number(editingRelationship.tension ?? editingRelationship.strength ?? 3);
      setTension(Number.isFinite(rawTension) ? Math.min(5, Math.max(1, Math.round(rawTension))) : 3);
      setBidirectional(editingRelationship.bidirectional !== false);
      return;
    }
    const defaultA = initialSourceId && characters.some((c) => c.id === initialSourceId)
      ? initialSourceId
      : characters[0]?.id ?? '';
    const defaultB = characters.find((c) => c.id !== defaultA)?.id ?? '';
    setCharacterIdA(defaultA);
    setCharacterIdB(defaultB);
    setRelType('搭档');
    setDescription('');
    setTension(3);
    setBidirectional(true);
  }, [open, editingRelationship, initialSourceId, characters]);

  useModalEscape(open, onClose, {
    id: 'relationship-modal',
    priority: ESCAPE_PRIORITY.MODAL,
    canClose: !saving && !deleting
  });

  if (!open) return null;

  const isEdit = Boolean(editingRelationship);
  const validation = validateRelationshipDraft({
    characterIdA,
    characterIdB,
    relType,
    description,
    tension,
    bidirectional
  });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!validation.valid || saving || deleting) return;
    setSaving(true);
    setSubmitError('');
    try {
      const cleanType = relType.trim();
      const payload: Partial<CharacterRelationship> = {
        characterIdA,
        characterIdB,
        relType: cleanType,
        relLabel: cleanType,
        description: description.trim(),
        tension,
        strength: tension,
        bidirectional
      };
      if (editingRelationship) {
        await updateRelationship(projectId, editingRelationship.id, payload);
        show('关系已更新', { type: 'success' });
      } else {
        await createRelationship(projectId, payload);
        show('已新增人物关系', { type: 'success' });
      }
      onSaved();
      onClose();
    } catch (error) {
      setSubmitError(getReadableErrorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!editingRelationship || deleting || saving) return;
    const nameA = characters.find((c) => c.id === editingRelationship.characterIdA)?.name ?? '角色A';
    const nameB = characters.find((c) => c.id === editingRelationship.characterIdB)?.name ?? '角色B';
    const ok = await confirmDanger(
      `删除「${nameA} ↔ ${nameB}」的关系？`,
      '删除后将从关系图谱中移除该连线，角色设定本身不受影响。',
      '确认删除'
    );
    if (!ok) return;
    setDeleting(true);
    setSubmitError('');
    try {
      await deleteRelationship(projectId, editingRelationship.id);
      show('已删除人物关系', { type: 'success' });
      onSaved();
      onClose();
    } catch (error) {
      setSubmitError(getReadableErrorMessage(error));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px] dark:bg-black/65"
      role="dialog"
      aria-modal="true"
      aria-labelledby="relationship-modal-title"
      onClick={() => {
        if (!saving && !deleting) onClose();
      }}
    >
      <div
        className="max-h-[90vh] w-[min(94vw,520px)] overflow-y-auto rounded-2xl border border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
              <Network size={16} />
            </span>
            <div>
              <h2 id="relationship-modal-title" className="text-[16px] font-semibold text-ink">
                {isEdit ? '编辑人物关系' : '新增人物关系'}
              </h2>
              <p className="text-xs text-ink-muted">
                明确角色立场、关系张力与方向，写前上下文自动保持人际连贯
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving || deleting}
            aria-label="关闭人物关系弹窗"
            className="rounded-lg p-1.5 text-ink-muted transition hover:bg-parchment hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            <X size={15} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-5 py-4">
          {submitError && (
            <div className="rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-5 text-danger-ink">
              {submitError}
            </div>
          )}

          {/* 源角色 & 目标角色 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="block text-[11px] font-medium text-ink-secondary">源角色</span>
              <select
                value={characterIdA}
                onChange={(e) => setCharacterIdA(e.target.value)}
                disabled={saving || deleting}
                className="w-full rounded-xl border border-border-strong bg-paper px-3 py-2 text-[13px] text-ink outline-none focus:border-accent/60 focus:bg-card"
              >
                <option value="">请选择源角色…</option>
                {characters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="block text-[11px] font-medium text-ink-secondary">目标角色</span>
              <select
                value={characterIdB}
                onChange={(e) => setCharacterIdB(e.target.value)}
                disabled={saving || deleting}
                className={[
                  'w-full rounded-xl border bg-paper px-3 py-2 text-[13px] text-ink outline-none focus:bg-card',
                  validation.selfLoop
                    ? 'border-danger focus:border-danger'
                    : 'border-border-strong focus:border-accent/60'
                ].join(' ')}
              >
                <option value="">请选择目标角色…</option>
                {characters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {validation.selfLoop && (
            <p className="text-[11px] font-medium text-danger-ink">{RELATIONSHIP_SELF_LOOP_COPY}</p>
          )}

          {/* 关系类型（预设胶囊 + 自定义输入） */}
          <div className="space-y-2">
            <span className="block text-[11px] font-medium text-ink-secondary">关系类型</span>
            <div className="flex flex-wrap gap-1.5">
              {RELATIONSHIP_PRESETS.map((preset) => {
                const active = relType.trim() === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setRelType(preset)}
                    className={[
                      'whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition',
                      active
                        ? 'border-accent-border bg-accent-soft text-accent'
                        : 'border-border bg-paper text-ink-secondary hover:border-border-strong hover:text-ink'
                    ].join(' ')}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
            <input
              value={relType}
              onChange={(e) => setRelType(e.target.value)}
              placeholder="或输入自定义关系，如：旧日同僚、交易对象"
              className="w-full rounded-xl border border-border-strong bg-paper px-3 py-2 text-[13px] text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
            />
          </div>

          {/* 关系描述 */}
          <label className="block space-y-1">
            <span className="block text-[11px] font-medium text-ink-secondary">关系描述（选填）</span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="例如：表面互相试探合作，暗地各自隐瞒失踪名单线索…"
              className="w-full resize-none rounded-xl border border-border-strong bg-paper px-3 py-2 text-[13px] leading-5 text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
            />
          </label>

          {/* 张力强度 & 方向 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <span className="block text-[11px] font-medium text-ink-secondary">
                张力强度（1～5）
              </span>
              <div className="grid grid-cols-5 gap-1">
                {[1, 2, 3, 4, 5].map((level) => {
                  const active = tension === level;
                  return (
                    <button
                      key={level}
                      type="button"
                      onClick={() => setTension(level)}
                      className={[
                        'rounded-lg border py-1.5 text-xs font-medium transition',
                        active
                          ? 'border-accent-border bg-accent-soft text-accent'
                          : 'border-border bg-paper text-ink-secondary hover:border-border-strong hover:text-ink'
                      ].join(' ')}
                    >
                      ★{level}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-[11px] font-medium text-ink-secondary">关系方向</span>
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-track p-1">
                <button
                  type="button"
                  onClick={() => setBidirectional(true)}
                  className={[
                    'inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-medium transition',
                    bidirectional ? 'bg-card text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
                  ].join(' ')}
                >
                  <ArrowLeftRight size={12} />
                  双向
                </button>
                <button
                  type="button"
                  onClick={() => setBidirectional(false)}
                  className={[
                    'inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-medium transition',
                    !bidirectional ? 'bg-card text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
                  ].join(' ')}
                >
                  <ArrowRight size={12} />
                  单向
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
            {isEdit ? (
              <button
                type="button"
                onClick={() => void handleDelete()}
                disabled={deleting || saving}
                className="inline-flex items-center gap-1 rounded-xl border border-danger-border bg-danger-soft px-3 py-1.5 text-xs font-medium text-danger transition hover:bg-danger hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
              >
                {deleting ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                删除关系
              </button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={saving || deleting}
                className="rounded-xl border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!validation.valid || saving || deleting}
                title={!validation.valid ? validation.reason : isEdit ? '保存关系修改' : '创建人物关系'}
                className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
                {isEdit ? '保存修改' : '确认创建'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

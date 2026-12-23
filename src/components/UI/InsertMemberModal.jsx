import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { useStore } from '../../store/useStore.js'

const SIDE = { left: '左', right: '右' }

// 配下の人数（本人は含まない）
function countDescendants(members, rootId) {
  const kids = {}
  for (const m of Object.values(members)) if (m.parentId) (kids[m.parentId] ||= []).push(m.id)
  const stack = [...(kids[rootId] || [])]
  let n = 0
  while (stack.length) { n++; stack.push(...(kids[stack.pop()] || [])) }
  return n
}

// 左右が埋まっている人の間に、新しいメンバーを割り込ませる確認画面。
// 今いる人を、新メンバーの左右どちらにつなぐかを選ぶ（初期値は今と同じ側）。
export default function InsertMemberModal() {
  const target = useStore((s) => s.insertTarget)
  const members = useStore((s) => s.members)
  const closeInsert = useStore((s) => s.closeInsert)
  const insertNode = useStore((s) => s.insertNode)
  const [side, setSide] = useState('left')
  const [busy, setBusy] = useState(false)

  useEffect(() => { if (target) { setSide(target.position); setBusy(false) } }, [target])

  // 開いたまま組織図を離れたら閉じる（戻ってきたときに出たままにしない）
  useEffect(() => closeInsert, [closeInsert])

  const parent = target && members[target.parentId]
  const child = target && Object.values(members).find((m) => m.parentId === target.parentId && m.position === target.position)
  if (!parent || !child) return null

  const parentName = parent.name || '（名前なし）'
  const childName = child.name || '（名前なし）'
  const below = countDescendants(members, child.id)

  async function handleInsert() {
    if (busy) return
    setBusy(true)
    const ok = await insertNode(target.parentId, target.position, side)
    if (ok) closeInsert()
    else { setBusy(false); alert('追加できませんでした。時間をおいて再度お試しください。') }
  }

  return (
    <>
      <div onClick={busy ? undefined : closeInsert} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 50 }} />
      <div role="dialog" aria-label="間にメンバーを追加" style={{
        position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
        width: 'min(380px, 92vw)', maxHeight: '90vh', overflowY: 'auto', boxSizing: 'border-box',
        background: 'white', borderRadius: 12, boxShadow: '0 20px 60px rgba(0,0,0,0.30)',
        zIndex: 51, padding: 22, display: 'flex', flexDirection: 'column', gap: 14,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ flex: 1, fontSize: 16, fontWeight: 700, color: '#1F2937' }}>間にメンバーを追加</div>
          <button onClick={closeInsert} disabled={busy} aria-label="閉じる"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9CA3AF', padding: 0, display: 'flex' }}><X size={20} /></button>
        </div>

        {/* 追加後のつながり */}
        <div style={{ background: '#F9FAFB', borderRadius: 10, padding: '14px 12px', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <Card name={parentName} />
          <Link label={SIDE[target.position]} />
          <Card name="新メンバー" isNew />
          <Link label={SIDE[side]} />
          <Card name={childName} note={below ? `配下${below}人も一緒に移動` : ''} />
        </div>

        <div>
          <div style={{ fontSize: 13, color: '#374151', lineHeight: 1.6, marginBottom: 8, overflowWrap: 'anywhere' }}>
            「{childName}」を、新メンバーのどちら側につなぎますか？
          </div>
          <div role="radiogroup" aria-label="つなぐ側" style={{ display: 'flex', gap: 6, background: '#F3F4F6', borderRadius: 10, padding: 4 }}>
            {['left', 'right'].map((v) => (
              <button key={v} type="button" role="radio" aria-checked={side === v} onClick={() => setSide(v)} disabled={busy}
                style={{
                  flex: 1, padding: '9px 6px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 700,
                  background: side === v ? 'white' : 'transparent', color: side === v ? '#7C3AED' : '#6B7280',
                  boxShadow: side === v ? '0 1px 3px rgba(0,0,0,0.12)' : 'none',
                }}>
                {SIDE[v]}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10 }}>
          <button onClick={closeInsert} disabled={busy}
            style={{ flex: 1, padding: 11, borderRadius: 8, border: '1px solid #D1D5DB', background: 'white', fontSize: 14, cursor: 'pointer', color: '#374151' }}>
            キャンセル
          </button>
          <button onClick={handleInsert} disabled={busy}
            style={{ flex: 1, padding: 11, borderRadius: 8, border: 'none', background: '#7C3AED', color: 'white', fontSize: 14, fontWeight: 700, cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.6 : 1 }}>
            {busy ? '追加中…' : '追加'}
          </button>
        </div>
      </div>
    </>
  )
}

function Card({ name, note, isNew }) {
  return (
    <div style={{
      width: 190, maxWidth: '100%', boxSizing: 'border-box', padding: '7px 10px', borderRadius: 8, textAlign: 'center',
      border: isNew ? '2px dashed #7C3AED' : '1px solid #D1D5DB', background: isNew ? '#FAF5FF' : 'white',
    }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: isNew ? '#7C3AED' : '#1F2937', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</div>
      {note && <div style={{ fontSize: 11, color: '#6B7280', marginTop: 1 }}>{note}</div>}
    </div>
  )
}

function Link({ label }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', height: 24, position: 'relative' }}>
      <div style={{ width: 2, height: '100%', background: '#C4C4C4' }} />
      <span style={{ position: 'absolute', left: 9, fontSize: 11, fontWeight: 700, color: '#6B7280' }}>{label}</span>
    </div>
  )
}

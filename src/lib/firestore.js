import {
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  orderBy,
  writeBatch,
  serverTimestamp,
} from 'firebase/firestore'
import { db } from './firebase.js'

// === パスヘルパー ============================================
const chartsCol  = (uid) => collection(db, 'users', uid, 'charts')
const chartDoc   = (uid, chartId) => doc(db, 'users', uid, 'charts', chartId)
const membersCol = (uid, chartId) => collection(db, 'users', uid, 'charts', chartId, 'members')
const memberDoc  = (uid, chartId, memberId) => doc(db, 'users', uid, 'charts', chartId, 'members', memberId)
const shareConfigDoc = (uid, chartId) => doc(db, 'users', uid, 'charts', chartId, '_meta', 'share')
const shareTokenDoc  = (token) => doc(db, 'shareTokens', token)
const bookmarksCol   = (uid) => collection(db, 'users', uid, 'bookmarks')
const bookmarkDoc    = (uid, bookmarkId) => doc(db, 'users', uid, 'bookmarks', bookmarkId)
const bookmarkId     = (ownerUid, chartId) => `${ownerUid}_${chartId}`

// === ユーティリティ ==========================================
// 共有リンクの合言葉。推測されないよう暗号用の乱数（crypto.getRandomValues）を使い、
// 偏りが出ないように範囲外の値は捨てて引き直す（57文字 × 12桁 ≒ 70ビット）。
function generateToken() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const limit = 256 - (256 % chars.length)
  let token = ''
  while (token.length < 12) {
    const buf = new Uint8Array(16)
    crypto.getRandomValues(buf)
    for (const b of buf) {
      if (b < limit && token.length < 12) token += chars[b % chars.length]
    }
  }
  return token
}

// === 役職（アカウント共通・users/{uid}/_meta/roles）=========
const rolesDoc = (uid) => doc(db, 'users', uid, '_meta', 'roles')

export function subscribeUserRoles(uid, callback, onError) {
  return onSnapshot(
    rolesDoc(uid),
    (snap) => callback(snap.exists() && Array.isArray(snap.data().list) ? snap.data().list : [], { fromCache: snap.metadata.fromCache }),
    onError || ((err) => { console.warn('roles subscribe failed', err); callback([]) }),
  )
}

export async function saveUserRoles(uid, list) {
  await setDoc(rolesDoc(uid), { list, updatedAt: serverTimestamp() })
}

// 単発取得（共有閲覧ページでオーナーの役職の色・名称を表示するため）
export async function getUserRoles(uid) {
  try {
    const snap = await getDoc(rolesDoc(uid))
    return snap.exists() && Array.isArray(snap.data().list) ? snap.data().list : []
  } catch (_) {
    return []
  }
}

// 既存アカウント（組織図を持つ）には初回のみデフォルト役職をseed。新規は空のまま。
export async function seedDefaultRolesIfNeeded(uid, defaultRoles) {
  const snap = await getDoc(rolesDoc(uid))
  if (snap.exists()) return
  const chartsSnap = await getDocs(chartsCol(uid))
  if (chartsSnap.empty) return
  await setDoc(rolesDoc(uid), { list: defaultRoles, updatedAt: serverTimestamp() })
}

// === ユーザープラン購読 =====================================
// users/{uid} ドキュメントの plan フィールドを購読（無ければ 'free'）
export function subscribeUserPlan(uid, callback, onError) {
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => callback(snap.exists() ? (snap.data().plan || 'free') : 'free', { fromCache: snap.metadata.fromCache }),
    onError || ((err) => { console.warn('plan subscribe failed', err); callback('free') }),
  )
}

// === 組織図（Chart）操作 ====================================

export async function createChart(uid, title) {
  const ref = await addDoc(chartsCol(uid), {
    title: title || '新しい組織図',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })
  return ref.id
}

// サンプル組織図を作成（バイナリー構造を即体感してもらうオンボーディング用）。
// 新規ユーザーの「最初の1個を作って中身が見える」アクティブ化を狙う。
export async function createSampleChart(uid) {
  const chartRef = await addDoc(chartsCol(uid), {
    title: 'サンプル組織図',
    isSample: true, // 無料枠のカウント対象外（オンボーディング用）
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })
  const chartId = chartRef.id
  const col = membersCol(uid, chartId)

  // 親IDを参照し合うので、先に doc 参照(ID)を確保してからバッチ書き込み
  const root = doc(col)
  const aL   = doc(col)
  const aR   = doc(col)
  const aLL  = doc(col)
  const aLR  = doc(col)
  const aRL  = doc(col)

  const base = { photo: null, collapsed: false, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }
  const batch = writeBatch(db)
  batch.set(root, { ...base, name: 'あなた',     role: '', job: 'リーダー', parentId: null,    position: null    })
  batch.set(aL,   { ...base, name: '紹介者A',   role: '', job: '左ライン', parentId: root.id, position: 'left'  })
  batch.set(aR,   { ...base, name: '紹介者B',   role: '', job: '右ライン', parentId: root.id, position: 'right' })
  batch.set(aLL,  { ...base, name: 'Aの紹介①', role: '', job: '',         parentId: aL.id,   position: 'left'  })
  batch.set(aLR,  { ...base, name: 'Aの紹介②', role: '', job: '',         parentId: aL.id,   position: 'right' })
  batch.set(aRL,  { ...base, name: 'Bの紹介①', role: '', job: '',         parentId: aR.id,   position: 'left'  })
  await batch.commit()

  return chartId
}

// 左右ポイントの設定（方式、種別ごとのポイント、未設定のメンバーのポイント）
// mode: 'auto'（種別から自動計算）| 'manual'（メンバーごとに左右の数字を直接入力）
export async function saveChartPointSettings(uid, chartId, pointTypes, pointDefault, mode = 'auto') {
  await updateDoc(chartDoc(uid, chartId), {
    pointMode: mode === 'manual' ? 'manual' : 'auto',
    pointTypes,
    pointDefault,
    updatedAt: serverTimestamp(),
  })
}

export async function renameChart(uid, chartId, title) {
  await updateDoc(chartDoc(uid, chartId), {
    title,
    updatedAt: serverTimestamp(),
  })
}

export async function deleteChart(uid, chartId) {
  // メンバーを全削除
  const memSnap = await getDocs(membersCol(uid, chartId))
  const batch = writeBatch(db)
  memSnap.forEach((m) => batch.delete(m.ref))
  // 共有設定・トークンは「存在する場合のみ」削除（未共有の組織図で不要な書込み＝ルール違反を避ける）
  try {
    const shareSnap = await getDoc(shareConfigDoc(uid, chartId))
    if (shareSnap.exists()) {
      if (shareSnap.data().token) batch.delete(shareTokenDoc(shareSnap.data().token))
      batch.delete(shareConfigDoc(uid, chartId))
    }
  } catch (_) { /* noop */ }
  // chart 本体削除
  batch.delete(chartDoc(uid, chartId))
  await batch.commit()
}

// 購読系の callback には (データ, { fromCache }) を渡す。fromCache は端末に保存した
// データだけで返したかどうかで、「まだ読み込み中」と「本当に0件」を見分けるのに使う。
// onError を渡すと、購読が失敗して止まったときに呼ばれる（呼び出し側で再接続する）。
const meta = (snap) => ({ fromCache: snap.metadata.fromCache })

export function subscribeCharts(uid, callback, onError) {
  const q = query(chartsCol(uid), orderBy('updatedAt', 'desc'))
  return onSnapshot(q, (snap) => {
    const list = []
    snap.forEach((d) => list.push({ id: d.id, ...d.data() }))
    callback(list, meta(snap))
  }, onError)
}

export function subscribeMembers(uid, chartId, callback, onError) {
  return onSnapshot(membersCol(uid, chartId), (snap) => {
    const map = {}
    snap.forEach((d) => { map[d.id] = { id: d.id, ...d.data() } })
    callback(map, meta(snap))
  }, onError)
}

async function touchChart(uid, chartId, { content = true } = {}) {
  // メンバー編集時に chart の updatedAt を更新
  const data = { updatedAt: serverTimestamp() }
  // ブックマークした人の「更新あり」表示に使う。ノードの開閉のような見た目だけの
  // 変更で進めると、中身が同じなのにマークが点いて信用されなくなる
  if (content) data.contentUpdatedAt = serverTimestamp()
  try {
    await updateDoc(chartDoc(uid, chartId), data)
  } catch (_) { /* noop */ }
}

// === メンバー操作（既存とAPI互換、引数に chartId 追加） =====

export async function addMember(uid, chartId, data) {
  const ref = await addDoc(membersCol(uid, chartId), {
    ...data,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })
  touchChart(uid, chartId)
  return ref.id
}

// 親とその子の間に新しいメンバーを割り込ませる。
// 作成とつなぎ替えを1回のバッチで書く（片方だけ成功して、配下が切れたり重なったりしないように）。
export async function insertMemberAbove(uid, chartId, data, childId, childPosition) {
  const ref = doc(membersCol(uid, chartId))
  const batch = writeBatch(db)
  batch.set(ref, { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() })
  batch.update(memberDoc(uid, chartId, childId), {
    parentId: ref.id,
    position: childPosition,
    updatedAt: serverTimestamp(),
  })
  await batch.commit()
  touchChart(uid, chartId)
  return ref.id
}

export async function updateMember(uid, chartId, memberId, data) {
  await updateDoc(memberDoc(uid, chartId, memberId), {
    ...data,
    updatedAt: serverTimestamp(),
  })
  touchChart(uid, chartId, { content: Object.keys(data).some((k) => k !== 'collapsed') })
}

export async function deleteMember(uid, chartId, memberId) {
  await deleteDoc(memberDoc(uid, chartId, memberId))
  touchChart(uid, chartId)
}

export async function restoreMember(uid, chartId, memberId, data) {
  await setDoc(memberDoc(uid, chartId, memberId), {
    ...data,
    updatedAt: serverTimestamp(),
  })
  touchChart(uid, chartId)
}

// === 共有関連（chartId スコープ）===========================

export async function getShareConfig(uid, chartId) {
  const snap = await getDoc(shareConfigDoc(uid, chartId))
  return snap.exists() ? snap.data() : null
}

// branding=true のとき、共有ページに Treevia の獲得CTA（透かし）を表示する。
// 公開ビューはオーナーの plan を直接読めないため、ここで share ドキュメントに
// フラグを書き込んで非ログイン閲覧者にも判定できるようにする。
export async function setShareEnabled(uid, chartId, enabled, branding = true) {
  const cur = await getShareConfig(uid, chartId)
  let token = cur?.token
  if (!token) {
    token = generateToken()
    await setDoc(shareTokenDoc(token), { uid, chartId, createdAt: serverTimestamp() })
  }
  const allowCopy = cur?.allowCopy ?? false // 既定は複製不可。既存値は保持
  const showPoints = cur?.showPoints ?? true // 左右ポイントの表示。既定は表示
  await setDoc(shareConfigDoc(uid, chartId), {
    enabled,
    token,
    branding,
    allowCopy,
    showPoints,
    updatedAt: serverTimestamp(),
  })
  return { enabled, token, branding, allowCopy, showPoints }
}

export async function regenerateShareToken(uid, chartId, branding = true) {
  const cur = await getShareConfig(uid, chartId)
  if (cur?.token) {
    try { await deleteDoc(shareTokenDoc(cur.token)) } catch (_) { /* noop */ }
  }
  const token = generateToken()
  await setDoc(shareTokenDoc(token), { uid, chartId, createdAt: serverTimestamp() })
  const allowCopy = cur?.allowCopy ?? false
  const showPoints = cur?.showPoints ?? true
  await setDoc(shareConfigDoc(uid, chartId), {
    enabled: true,
    token,
    branding,
    allowCopy,
    showPoints,
    updatedAt: serverTimestamp(),
  })
  return { enabled: true, token, branding, allowCopy, showPoints }
}

// 複製許可フラグの更新（共有設定の一部）。デフォルトは false（複製不可）。
export async function setShareAllowCopy(uid, chartId, allowCopy) {
  await setDoc(
    shareConfigDoc(uid, chartId),
    { allowCopy: !!allowCopy, updatedAt: serverTimestamp() },
    { merge: true },
  )
  return getShareConfig(uid, chartId)
}

// 共有ページに左右ポイントを表示するか。デフォルトは true（表示）
export async function setShareShowPoints(uid, chartId, showPoints) {
  await setDoc(
    shareConfigDoc(uid, chartId),
    { showPoints: !!showPoints, updatedAt: serverTimestamp() },
    { merge: true },
  )
  return getShareConfig(uid, chartId)
}

// === 共有組織図の複製（コピー方式） =========================
// 共有トークンから、複製可能（enabled かつ allowCopy）な組織図のデータを取得。
// 不可なら null を返す。役職は呼び出し側で引き継がない。
export async function getSharedChartForCopy(token) {
  const info = await getShareTokenInfo(token)
  if (!info?.chartId) return null
  const { uid, chartId } = info
  const cfg = await getShareConfig(uid, chartId)
  if (!cfg?.enabled || !cfg?.allowCopy) return null

  const snap = await getDocs(membersCol(uid, chartId))
  const members = []
  snap.forEach((d) => members.push({ id: d.id, ...d.data() }))

  let title = null
  try {
    const cs = await getDoc(chartDoc(uid, chartId))
    if (cs.exists()) title = cs.data().title || null
  } catch (_) { /* オーナー以外は chart 本体を読めない場合あり */ }

  return { uid, chartId, title, members }
}

// プラン・組織図数の単発取得（閲覧モードでも使えるよう購読に依存しない）
export async function getUserPlan(uid) {
  try {
    const s = await getDoc(doc(db, 'users', uid))
    return s.exists() ? (s.data().plan || 'free') : 'free'
  } catch (_) {
    return 'free'
  }
}

export async function getChartCount(uid) {
  const s = await getDocs(chartsCol(uid))
  let n = 0
  s.forEach((d) => { if (!d.data().isSample) n++ }) // サンプルは数えない
  return n
}

// 共有メンバー配列から、自分のアカウントに新しい組織図を複製作成する。
// 親子(parentId)・左右(position)・名前・役割文字列(job)・段数・写真は引き継ぎ、
// 役職(role)は引き継がない（空にする）。ID は新規採番し parentId を張り替える。
export async function createChartFromSharedMembers(uid, title, sourceMembers) {
  const chartRef = await addDoc(chartsCol(uid), {
    title: title || '複製した組織図',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })
  const chartId = chartRef.id
  const col = membersCol(uid, chartId)

  // 旧ID → 新doc参照 のマップを先に作り、parentId を張り替える
  const idMap = new Map()
  for (const m of sourceMembers) idMap.set(m.id, doc(col))

  const batch = writeBatch(db)
  for (const m of sourceMembers) {
    const ref = idMap.get(m.id)
    const newParentId =
      m.parentId && idMap.has(m.parentId) ? idMap.get(m.parentId).id : null
    batch.set(ref, {
      name: m.name || '',
      role: '', // 役職は引き継がない
      job: m.job || '',
      dan: m.dan ?? null,
      photo: m.photo ?? null,
      parentId: newParentId,
      position: m.position ?? null,
      collapsed: !!m.collapsed,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  }
  await batch.commit()
  return chartId
}

export async function getShareTokenInfo(token) {
  const snap = await getDoc(shareTokenDoc(token))
  return snap.exists() ? snap.data() : null
}

export function subscribePublicMembers(uid, chartId, callback, onError) {
  return subscribeMembers(uid, chartId, callback, onError)
}

export function subscribeShareConfig(uid, chartId, callback, onError) {
  return onSnapshot(shareConfigDoc(uid, chartId), (snap) => {
    callback(snap.exists() ? snap.data() : null, meta(snap))
  }, onError)
}

// 共有組織図の「中身が最後に変わった時刻」。共有停止中は読めないので null を返す
export function subscribeChartContentUpdatedAt(uid, chartId, callback) {
  return onSnapshot(
    chartDoc(uid, chartId),
    (snap) => callback(snap.exists() ? snap.data({ serverTimestamps: 'estimate' }).contentUpdatedAt ?? null : null),
    () => callback(null),
  )
}

// === ブックマーク（他人の共有組織図を一覧からすぐ開けるように保存）=========
// ownerUid+chartId で重複登録を防ぐため、ドキュメントIDを決定的にする。
export async function addBookmark(uid, { token, ownerUid, chartId, label }) {
  const id = bookmarkId(ownerUid, chartId)
  await setDoc(bookmarkDoc(uid, id), {
    token, ownerUid, chartId,
    label: label || '無題',
    addedAt: serverTimestamp(),
    lastViewedAt: serverTimestamp(),
  })
  return id
}

export async function markBookmarkViewed(uid, ownerUid, chartId) {
  await updateDoc(bookmarkDoc(uid, bookmarkId(ownerUid, chartId)), { lastViewedAt: serverTimestamp() })
}

export async function removeBookmark(uid, id) {
  await deleteDoc(bookmarkDoc(uid, id))
}

export async function renameBookmark(uid, id, label) {
  await updateDoc(bookmarkDoc(uid, id), { label: label || '無題' })
}

export async function getBookmark(uid, ownerUid, chartId) {
  const snap = await getDoc(bookmarkDoc(uid, bookmarkId(ownerUid, chartId)))
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

export function subscribeBookmarks(uid, callback, onError) {
  const q = query(bookmarksCol(uid), orderBy('addedAt', 'desc'))
  return onSnapshot(
    q,
    (snap) => {
      const list = []
      // 既読記録の直後にサーバー時刻が未確定(null)だと「更新あり」が一瞬点くので推定値を使う
      snap.forEach((d) => list.push({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
      callback(list, meta(snap))
    },
    onError || ((err) => { console.warn('bookmarks subscribe failed', err); callback([], { fromCache: false }) }),
  )
}

// === 旧データからの自動移行 =================================
// users/{uid}/members → users/{uid}/charts/<newId>/members
// 完了後、旧 members と旧 _meta/share を削除する。
export async function migrateLegacyDataIfNeeded(uid) {
  // 既に charts があれば何もしない
  const chartsSnap = await getDocs(chartsCol(uid))
  if (!chartsSnap.empty) return null

  // 旧 members の存在チェック
  const legacySnap = await getDocs(collection(db, 'users', uid, 'members'))
  if (legacySnap.empty) return null

  // 新 chart 作成
  const newChartRef = doc(chartsCol(uid))
  const newChartId  = newChartRef.id

  // バッチで chart 本体 + 全メンバーをコピー
  const batch1 = writeBatch(db)
  batch1.set(newChartRef, {
    title: '全国組織図',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })
  legacySnap.forEach((m) => {
    batch1.set(memberDoc(uid, newChartId, m.id), m.data())
  })
  await batch1.commit()

  // 旧 members 削除
  const batch2 = writeBatch(db)
  legacySnap.forEach((m) => batch2.delete(m.ref))
  // 旧 _meta/share 削除（共有トークンも）
  try {
    const oldShare = await getDoc(doc(db, 'users', uid, '_meta', 'share'))
    if (oldShare.exists()) {
      if (oldShare.data().token) {
        try { await deleteDoc(shareTokenDoc(oldShare.data().token)) } catch (_) {}
      }
      batch2.delete(doc(db, 'users', uid, '_meta', 'share'))
    }
  } catch (_) { /* noop */ }
  await batch2.commit()

  return newChartId
}

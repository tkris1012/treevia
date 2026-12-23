import { create } from 'zustand'
import {
  addMember, insertMemberAbove, updateMember, deleteMember, restoreMember,
  createChart, createSampleChart, renameChart, deleteChart,
  getSharedChartForCopy, getUserPlan, getChartCount, createChartFromSharedMembers,
  removeBookmark, renameBookmark,
} from '../lib/firestore.js'
import { undoLimit, canAddMoreMembers, canCreateMoreCharts, FREE_MEMBER_LIMIT } from '../constants/plans.js'
import { MAX_ROLES, genRoleId } from '../constants/roles.js'
import { saveUserRoles } from '../lib/firestore.js'

// 子孫IDを全取得
function collectDescendants(members, rootId) {
  const result = []
  const queue = [rootId]
  while (queue.length) {
    const id = queue.shift()
    const children = Object.values(members).filter((m) => m.parentId === id)
    for (const c of children) {
      result.push(c.id)
      queue.push(c.id)
    }
  }
  return result
}

export const useStore = create((set, get) => ({
  // --- Auth ---
  user: null,
  setUser: (user) => set({ user }),
  authReady: false,                    // 最初のログイン確認が終わったか（終わるまでは読み込み中表示）
  setAuthReady: (v) => set({ authReady: !!v }),

  // --- 読み込み状態 ---
  // 「まだ届いていない」と「本当に0件」を見分けるためのフラグ。false の間は回転マークを出す
  chartsLoaded: false,
  setChartsLoaded: (v) => set({ chartsLoaded: !!v }),
  bookmarksLoaded: false,
  setBookmarksLoaded: (v) => set({ bookmarksLoaded: !!v }),
  membersLoaded: false,
  setMembersLoaded: (v) => set({ membersLoaded: !!v }),
  // 'ok' | 'retrying'（自動で再接続中） | 'failed'（何度か失敗。引き続き自動で再試行）
  connState: 'ok',
  setConnState: (v) => set({ connState: v }),

  // --- Plan（料金プラン） ---
  plan: 'free',                        // 'free' | 'light' | 'pro'
  setPlan: (plan) => set({ plan: plan || 'free' }),
  // プランを読み込み済みか。読み込み前に案内を出すと、ライトの人に「ライトを購入」が見えてしまう
  planLoaded: false,
  setPlanLoaded: (v) => set({ planLoaded: !!v }),

  // --- Upgrade Prompt（有料機能のロック表示） ---
  upgrade: null,                       // { feature } | null
  showUpgrade: (feature) => set({ upgrade: { feature } }),
  closeUpgrade: () => set({ upgrade: null }),

  // --- Roles（カスタム役職・アカウント共通） ---
  roles: [],                           // [{ id, name, color }]（最大10）
  setRoles: (roles) => set({ roles: Array.isArray(roles) ? roles : [] }),
  roleManagerOpen: false,
  openRoleManager: () => set({ roleManagerOpen: true }),
  closeRoleManager: () => set({ roleManagerOpen: false }),

  // 役職リストを保存（楽観更新＋Firestore）
  persistRoles: async (next) => {
    const { user, roles } = get()
    if (!user) return
    const prev = roles
    set({ roles: next })
    try {
      await saveUserRoles(user.uid, next)
    } catch (e) {
      console.error('saveUserRoles failed', e)
      set({ roles: prev })
    }
  },
  addRole: (name, color) => {
    const { roles, persistRoles } = get()
    if (roles.length >= MAX_ROLES) return
    persistRoles([...roles, { id: genRoleId(), name: name || '新しい役職', color: color || '#8B5CF6' }])
  },
  updateRole: (id, patch) => {
    const { roles, persistRoles } = get()
    persistRoles(roles.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  },
  deleteRole: (id) => {
    const { roles, persistRoles } = get()
    persistRoles(roles.filter((r) => r.id !== id))
  },
  moveRole: (id, dir) => {
    const { roles, persistRoles } = get()
    const i = roles.findIndex((r) => r.id === id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= roles.length) return
    const next = [...roles]
    ;[next[i], next[j]] = [next[j], next[i]]
    persistRoles(next)
  },

  // --- Charts (組織図リスト) ---
  charts: [],                          // [{ id, title, createdAt, updatedAt }]
  setCharts: (charts) => set({ charts }),
  currentChartId: null,                // 表示中の組織図ID（null = リスト画面）
  setCurrentChartId: (id) => set({ currentChartId: id, undoStack: [], redoStack: [] }),

  // 新規作成した空の組織図に入った直後、最初のメンバー追加を自動実行するためのフラグ
  autoAddRoot: false,
  setAutoAddRoot: (v) => set({ autoAddRoot: !!v }),

  // --- Members（現在の組織図のメンバー） ---
  members: {},
  setMembers: (members) => set({ members }),

  // --- UI State ---
  selectedId: null,
  setSelectedId: (id) => set({ selectedId: id }),

  panelOpen: false,
  setPanelOpen: (open) => set({ panelOpen: open }),

  dragState: null,
  setDragState: (s) => set({ dragState: s }),

  // --- Sync Status ---
  syncStatus: 'synced',
  setSyncStatus: (s) => set({ syncStatus: s }),

  // --- Filter ---
  roleFilter: 'ALL',
  setRoleFilter: (f) => set({ roleFilter: f }),

  // --- View Mode ---
  viewMode: 'owner',                   // 'owner' | 'view'
  setViewMode: (m) => set({ viewMode: m }),
  viewerName: null,
  setViewerName: (n) => set({ viewerName: n }),
  viewerChartTitle: null,              // 閲覧モード時の組織図タイトル
  setViewerChartTitle: (t) => set({ viewerChartTitle: t }),
  viewerPointConfig: null,             // 閲覧モード時のポイント設定 { pointMode, pointTypes, pointDefault }
  setViewerPointConfig: (c) => set({ viewerPointConfig: c }),
  // 左右ポイントを全員のノードに出すか（オフならルートだけ）。端末ごとの表示の好み
  showAllPoints: (() => { try { return localStorage.getItem('treevia:points:all') === '1' } catch (_) { return false } })(),
  setShowAllPoints: (v) => {
    try { localStorage.setItem('treevia:points:all', v ? '1' : '0') } catch (_) { /* noop */ }
    set({ showAllPoints: !!v })
  },
  viewerOwnerUid: null,                // 閲覧モード時、共有元オーナーのuid（ブックマーク保存用）
  setViewerOwnerUid: (uid) => set({ viewerOwnerUid: uid }),
  viewerChartId: null,                 // 閲覧モード時、共有元のchartId（ブックマーク保存用）
  setViewerChartId: (id) => set({ viewerChartId: id }),

  // --- Bookmarks（他人の共有組織図をすぐ開けるように保存） ---
  bookmarks: [],                       // [{ id, token, ownerUid, chartId, label, addedAt }]
  setBookmarks: (bookmarks) => set({ bookmarks }),
  renameBookmarkAction: async (id, label) => {
    const { user, bookmarks } = get()
    if (!user) return
    const prev = bookmarks
    set({ bookmarks: bookmarks.map((b) => (b.id === id ? { ...b, label } : b)) })
    try {
      await renameBookmark(user.uid, id, label)
    } catch (e) {
      console.error('renameBookmark failed', e)
      set({ bookmarks: prev })
    }
  },
  removeBookmarkAction: (id) => {
    const { user, bookmarks } = get()
    if (!user) return
    const bookmark = bookmarks.find((b) => b.id === id)
    if (!bookmark) return
    get().showConfirm(
      `「${bookmark.label || '無題'}」のブックマークを削除します。よろしいですか？`,
      async () => {
        get().closeConfirm()
        const prev = get().bookmarks
        set({ bookmarks: prev.filter((b) => b.id !== id) })
        try {
          await removeBookmark(user.uid, id)
        } catch (e) {
          console.error('removeBookmark failed', e)
          set({ bookmarks: prev })
        }
      }
    )
  },

  // --- Share ---
  shareConfig: null,                   // { enabled, token, branding, allowCopy } | null
  setShareConfig: (c) => set({ shareConfig: c }),

  // --- 複製後の「次へ共有」ナビ ---
  postCopyPrompt: false,
  setPostCopyPrompt: (v) => set({ postCopyPrompt: !!v }),

  // 共有された組織図を自分のアカウントに複製する（コピー方式）。
  // user は auth.currentUser を渡す（閲覧モードでは store.user が未設定のため）。
  // 戻り値: { ok, newId } または { ok:false, reason }
  importSharedChart: async (token, user) => {
    if (!user || !token) return { ok: false, reason: 'no_user' }
    const { setSyncStatus } = get()
    setSyncStatus('syncing')
    try {
      const data = await getSharedChartForCopy(token)
      if (!data) return { ok: false, reason: 'not_allowed' }
      const plan = await getUserPlan(user.uid)
      const count = await getChartCount(user.uid)
      if (!canCreateMoreCharts(plan, count)) return { ok: false, reason: 'chart_limit' }
      if (plan === 'free' && data.members.length > FREE_MEMBER_LIMIT) {
        return { ok: false, reason: 'too_many', total: data.members.length }
      }
      const title = data.title ? `${data.title}（コピー）` : '複製した組織図'
      const newId = await createChartFromSharedMembers(user.uid, title, data.members)
      return { ok: true, newId }
    } catch (e) {
      console.error('importSharedChart failed', e)
      return { ok: false, reason: 'error' }
    } finally {
      setSyncStatus('synced')
    }
  },

  viewerCollapse: {},
  setViewerCollapse: (id, v) => set((s) => ({
    viewerCollapse: { ...s.viewerCollapse, [id]: v },
  })),

  // --- Confirm Dialog ---
  // checkbox（任意）: { label } を渡すと確認ダイアログにチェックボックスが出る。
  // onOk はチェック状態(boolean)を引数で受け取る（checkbox未指定時は常に false）。
  confirm: null,
  showConfirm: (message, onOk, checkbox) => set({ confirm: { message, onOk, checkbox } }),
  closeConfirm: () => set({ confirm: null }),

  // --- Undo / Redo Stack ---
  undoStack: [],
  redoStack: [],
  pushUndo: () => {
    const { members, undoStack, plan } = get()
    const snapshot = JSON.parse(JSON.stringify(members))
    const next = [snapshot, ...undoStack].slice(0, undoLimit(plan))
    // 新しい変更を加えたら、それまでの「やり直す」履歴は無効になる
    set({ undoStack: next, redoStack: [] })
  },
  undo: async () => {
    const { undoStack, redoStack, user, currentChartId, setSyncStatus, plan } = get()
    if (!undoStack.length || !user || !currentChartId) return

    const [prev, ...rest] = undoStack
    const current = get().members
    const nextRedo = [current, ...redoStack].slice(0, undoLimit(plan))

    set({ undoStack: rest, redoStack: nextRedo, members: prev })

    setSyncStatus('syncing')
    try {
      const prevIds = new Set(Object.keys(prev))
      const curIds  = new Set(Object.keys(current))

      const toAdd    = [...prevIds].filter((id) => !curIds.has(id))
      const toDelete = [...curIds].filter((id) => !prevIds.has(id))
      const toUpdate = [...prevIds].filter((id) => curIds.has(id))

      await Promise.all([
        ...toAdd.map((id) => {
          const { id: _id, ...data } = prev[id]
          return restoreMember(user.uid, currentChartId, id, data)
        }),
        ...toDelete.map((id) => deleteMember(user.uid, currentChartId, id)),
        ...toUpdate.map((id) => {
          const { id: _id, ...data } = prev[id]
          return updateMember(user.uid, currentChartId, id, data)
        }),
      ])
    } catch (e) {
      console.error('undo failed', e)
    } finally {
      setSyncStatus('synced')
    }
  },
  redo: async () => {
    const { undoStack, redoStack, user, currentChartId, setSyncStatus, plan } = get()
    if (!redoStack.length || !user || !currentChartId) return

    const [next, ...rest] = redoStack
    const current = get().members
    const nextUndo = [current, ...undoStack].slice(0, undoLimit(plan))

    set({ redoStack: rest, undoStack: nextUndo, members: next })

    setSyncStatus('syncing')
    try {
      const nextIds = new Set(Object.keys(next))
      const curIds  = new Set(Object.keys(current))

      const toAdd    = [...nextIds].filter((id) => !curIds.has(id))
      const toDelete = [...curIds].filter((id) => !nextIds.has(id))
      const toUpdate = [...nextIds].filter((id) => curIds.has(id))

      await Promise.all([
        ...toAdd.map((id) => {
          const { id: _id, ...data } = next[id]
          return restoreMember(user.uid, currentChartId, id, data)
        }),
        ...toDelete.map((id) => deleteMember(user.uid, currentChartId, id)),
        ...toUpdate.map((id) => {
          const { id: _id, ...data } = next[id]
          return updateMember(user.uid, currentChartId, id, data)
        }),
      ])
    } catch (e) {
      console.error('redo failed', e)
    } finally {
      setSyncStatus('synced')
    }
  },

  // --- Chart Actions ---

  createNewChart: async (title) => {
    const { user, setSyncStatus } = get()
    if (!user) return null
    setSyncStatus('syncing')
    try {
      const id = await createChart(user.uid, title?.trim() || '新しい組織図')
      return id
    } catch (e) {
      console.error('createChart failed', e)
      return null
    } finally {
      setSyncStatus('synced')
    }
  },

  createSampleChart: async () => {
    const { user, setSyncStatus } = get()
    if (!user) return null
    setSyncStatus('syncing')
    try {
      return await createSampleChart(user.uid)
    } catch (e) {
      console.error('createSampleChart failed', e)
      return null
    } finally {
      setSyncStatus('synced')
    }
  },

  renameCurrentChart: async (chartId, title) => {
    const { user, setSyncStatus } = get()
    if (!user) return
    setSyncStatus('syncing')
    try {
      await renameChart(user.uid, chartId, title.trim() || '無題')
    } catch (e) {
      console.error('renameChart failed', e)
    } finally {
      setSyncStatus('synced')
    }
  },

  deleteChartById: async (chartId) => {
    const { user, setSyncStatus, closeConfirm, charts, currentChartId } = get()
    if (!user) return
    const chart = charts.find((c) => c.id === chartId)
    if (!chart) return
    get().showConfirm(
      `「${chart.title}」を削除します。中身のメンバーも全て消えます。よろしいですか？`,
      async () => {
        closeConfirm()
        setSyncStatus('syncing')
        try {
          await deleteChart(user.uid, chartId)
          if (currentChartId === chartId) {
            set({ currentChartId: null, members: {} })
          }
        } catch (e) {
          console.error('deleteChart failed', e)
        } finally {
          setSyncStatus('synced')
        }
      }
    )
  },

  // --- Member Actions ---

  addNode: async (parentId, position) => {
    const { user, currentChartId, plan, members, pushUndo, setSyncStatus } = get()
    if (!user || !currentChartId) return

    // 無料プランのメンバー上限チェック
    if (!canAddMoreMembers(plan, Object.keys(members).length)) {
      get().showUpgrade('members')
      return
    }

    pushUndo()
    setSyncStatus('syncing')

    const data = {
      name: '新メンバー',
      role: '',
      job: '',
      photo: null,
      parentId: parentId ?? null,
      position: position ?? null,
      collapsed: false,
    }

    try {
      const newId = await addMember(user.uid, currentChartId, data)
      set({ selectedId: newId, panelOpen: true })
    } catch (e) {
      console.error('addNode failed', e)
    } finally {
      setSyncStatus('synced')
    }
  },

  // --- 割り込み追加（埋まっている枠の間に新しいメンバーを入れる） ---
  insertTarget: null, // { parentId, position }
  openInsert: (parentId, position) => {
    const { plan, members } = get()
    // 上限に達しているなら、左右を選ばせる前に案内する
    if (!canAddMoreMembers(plan, Object.keys(members).length)) {
      get().showUpgrade('members')
      return
    }
    set({ insertTarget: { parentId, position } })
  },
  closeInsert: () => set({ insertTarget: null }),

  // parentId の position 側にいる人の上に新メンバーを入れ、その人（配下ごと）を
  // 新メンバーの childPosition 側につなぐ。成功したら true
  insertNode: async (parentId, position, childPosition) => {
    const { user, currentChartId, plan, members, pushUndo, setSyncStatus } = get()
    if (!user || !currentChartId || !members[parentId]) return false
    const child = Object.values(members).find((m) => m.parentId === parentId && m.position === position)
    if (!child) return false
    if (!canAddMoreMembers(plan, Object.keys(members).length)) {
      get().showUpgrade('members')
      return false
    }

    pushUndo()
    setSyncStatus('syncing')
    try {
      const newId = await insertMemberAbove(user.uid, currentChartId, {
        name: '新メンバー',
        role: '',
        job: '',
        photo: null,
        parentId,
        position,
        collapsed: false,
      }, child.id, childPosition)
      set({ selectedId: newId, panelOpen: true })
      return true
    } catch (e) {
      console.error('insertNode failed', e)
      // 何も変わっていないので、積んだ「元に戻す」を取り除く
      set((s) => ({ undoStack: s.undoStack.slice(1) }))
      return false
    } finally {
      setSyncStatus('synced')
    }
  },

  toggleCollapsed: async (memberId) => {
    const { user, viewMode, currentChartId, members, viewerCollapse, setSyncStatus } = get()
    const cur = members[memberId]
    if (!cur) return

    if (viewMode === 'view') {
      const curOverride = memberId in viewerCollapse ? viewerCollapse[memberId] : !!cur.collapsed
      set((s) => ({
        viewerCollapse: { ...s.viewerCollapse, [memberId]: !curOverride },
      }))
      return
    }

    if (!user || !currentChartId) return
    const next = !cur.collapsed
    set((s) => ({
      members: { ...s.members, [memberId]: { ...s.members[memberId], collapsed: next } },
    }))
    setSyncStatus('syncing')
    try {
      await updateMember(user.uid, currentChartId, memberId, { collapsed: next })
    } catch (e) {
      console.error('toggleCollapsed failed', e)
      set((s) => ({
        members: { ...s.members, [memberId]: { ...s.members[memberId], collapsed: cur.collapsed } },
      }))
    } finally {
      setSyncStatus('synced')
    }
  },

  // メンバー削除：デフォルトは配下を消さない方針だが、確認ダイアログのチェックボックスで
  // 「配下ごと削除」も選べる。
  // - 子0人：そのまま削除（チェックボックスなし）
  // - 子1人・チェックなし：削除せず、祖父母の直下（削除したメンバーがいた位置）に自動で繰り上げ接続
  // - 子2人（左右両方）・チェックなし：祖父母側の接続先が1つしか無く繰り上げできないため、
  //   チェックを入れて配下ごと削除するよう案内する
  // - チェックあり：配下（子孫全員）ごと削除
  deleteNode: async (targetId) => {
    const { user, currentChartId, members, pushUndo, setSyncStatus, closeConfirm } = get()
    if (!user || !currentChartId) return

    const target = members[targetId]
    if (!target) return
    const memberName = target.name ?? ''
    const directChildren = Object.values(members).filter((m) => m.parentId === targetId)

    if (directChildren.length === 0) {
      get().showConfirm(
        `「${memberName}」を削除します。よろしいですか？（元に戻すで復活可能）`,
        async () => {
          closeConfirm()
          pushUndo()
          setSyncStatus('syncing')
          try {
            await deleteMember(user.uid, currentChartId, targetId)
            set((s) => {
              const next = { ...s.members }
              delete next[targetId]
              return {
                members: next,
                selectedId: s.selectedId === targetId ? null : s.selectedId,
                panelOpen: s.selectedId === targetId ? false : s.panelOpen,
              }
            })
          } catch (e) {
            console.error('deleteNode failed', e)
          } finally {
            setSyncStatus('synced')
          }
        }
      )
      return
    }

    const allDescendants = collectDescendants(members, targetId)
    const soleChild = directChildren.length === 1 ? directChildren[0] : null

    get().showConfirm(
      `「${memberName}」を削除します。`,
      async (cascadeDelete) => {
        if (!cascadeDelete && directChildren.length >= 2) {
          alert('配下が2人（左右両方）いるため、繰り上げできません。「配下のメンバーも削除する」にチェックを入れて削除するか、先に一方を移動してください。')
          return
        }
        closeConfirm()
        pushUndo()
        setSyncStatus('syncing')
        try {
          if (cascadeDelete) {
            const allIds = [targetId, ...allDescendants]
            await Promise.all(allIds.map((id) => deleteMember(user.uid, currentChartId, id)))
            set((s) => {
              const next = { ...s.members }
              allIds.forEach((id) => delete next[id])
              return {
                members: next,
                selectedId: allIds.includes(s.selectedId) ? null : s.selectedId,
                panelOpen: allIds.includes(s.selectedId) ? false : s.panelOpen,
              }
            })
          } else {
            const newParentId = target.parentId ?? null
            const newPosition = target.position ?? null
            await updateMember(user.uid, currentChartId, soleChild.id, {
              parentId: newParentId,
              position: newPosition,
            })
            await deleteMember(user.uid, currentChartId, targetId)
            set((s) => {
              const next = { ...s.members }
              delete next[targetId]
              next[soleChild.id] = { ...next[soleChild.id], parentId: newParentId, position: newPosition }
              return {
                members: next,
                selectedId: s.selectedId === targetId ? null : s.selectedId,
                panelOpen: s.selectedId === targetId ? false : s.panelOpen,
              }
            })
          }
        } catch (e) {
          console.error('deleteNode failed', e)
        } finally {
          setSyncStatus('synced')
        }
      },
      { label: `配下のメンバー（${allDescendants.length}人）も一緒に削除する` }
    )
  },

  saveNode: async (memberId, data) => {
    const { user, currentChartId, pushUndo, setSyncStatus } = get()
    if (!user || !currentChartId) return

    pushUndo()
    setSyncStatus('syncing')
    try {
      await updateMember(user.uid, currentChartId, memberId, data)
      set((s) => ({
        members: {
          ...s.members,
          [memberId]: { ...s.members[memberId], ...data },
        },
      }))
    } catch (e) {
      console.error('saveNode failed', e)
    } finally {
      setSyncStatus('synced')
    }
  },

  moveNode: async (dragId, newParentId, newPosition) => {
    const { user, currentChartId, members, pushUndo, setSyncStatus, closeConfirm } = get()
    if (!user || !currentChartId) return

    if (newParentId === null) return

    const descendants = new Set(collectDescendants(members, dragId))
    if (descendants.has(newParentId)) return

    const siblings = Object.values(members).filter((m) => m.parentId === newParentId)
    const occupied = siblings.some((m) => m.id !== dragId && m.position === newPosition)
    if (occupied) return

    const dragName = members[dragId]?.name ?? ''
    const parentName = members[newParentId]?.name ?? ''
    const posLabel = newPosition === 'left' ? '左' : '右'
    const descCount = collectDescendants(members, dragId).length

    const subLabel = descCount > 0 ? `（配下${descCount}人と共に）` : ''

    get().showConfirm(
      `「${dragName}」${subLabel}を、「${parentName}」の${posLabel}に移動します。よろしいですか？`,
      async () => {
        closeConfirm()
        pushUndo()
        setSyncStatus('syncing')
        try {
          await updateMember(user.uid, currentChartId, dragId, {
            parentId: newParentId,
            position: newPosition,
          })
          set((s) => ({
            members: {
              ...s.members,
              [dragId]: { ...s.members[dragId], parentId: newParentId, position: newPosition },
            },
          }))
        } catch (e) {
          console.error('moveNode failed', e)
        } finally {
          setSyncStatus('synced')
        }
      }
    )
  },

  addRootNode: async () => {
    const { user, currentChartId, plan, members, pushUndo, setSyncStatus } = get()
    if (!user || !currentChartId) return

    // 無料プランのメンバー上限チェック
    if (!canAddMoreMembers(plan, Object.keys(members).length)) {
      get().showUpgrade('members')
      return
    }

    pushUndo()
    setSyncStatus('syncing')
    try {
      const newId = await addMember(user.uid, currentChartId, {
        name: '新メンバー',
        role: '',
        job: '',
        photo: null,
        parentId: null,
        position: null,
        collapsed: false,
      })
      set({ selectedId: newId, panelOpen: true })
    } catch (e) {
      console.error('addRootNode failed', e)
    } finally {
      setSyncStatus('synced')
    }
  },
}))

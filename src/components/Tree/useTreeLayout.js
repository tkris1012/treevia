import { useMemo } from 'react'
import { useStore } from '../../store/useStore.js'
import { buildRoleRank, filterMatcher } from '../../constants/roles.js'

export const NODE_W = 200
export const NODE_H = 72
export const GAP_X = 14
export const GAP_Y = 54
export const DOT_SIZE = 18  // フィルタ中のつなぎ役の点
const DOT_GAP_Y = 26

export function useTreeLayout(openDots) {
  const members        = useStore((s) => s.members)
  const roleFilter     = useStore((s) => s.roleFilter)
  const viewMode       = useStore((s) => s.viewMode)
  const viewerCollapse = useStore((s) => s.viewerCollapse)
  const roles          = useStore((s) => s.roles)

  // 閲覧モードでは viewerCollapse のオーバーライドを適用
  const effective = useMemo(() => {
    if (viewMode !== 'view') return members
    const result = {}
    Object.keys(members).forEach((id) => {
      const m = members[id]
      const collapsed = id in viewerCollapse ? viewerCollapse[id] : !!m.collapsed
      result[id] = { ...m, collapsed }
    })
    return result
  }, [members, viewMode, viewerCollapse])

  const roleRank = useMemo(() => buildRoleRank(roles), [roles])

  return useMemo(() => computeLayout(effective, roleFilter, roleRank, openDots), [effective, roleFilter, roleRank, openDots])
}

// 役職フィルタを適用した「表示用のメンバー」を作る。
// 条件に合う人と、そこへつながる途中の人（つなぎ役）を残す。つなぎ役は点（dot）にし、
// 分かれ道なしで続くつなぎ役は1つの点にまとめる。ルートは誰の組織図かわかるようカードのまま。
// openDots に先頭の人の ID が入っている点は、まとめた全員をカードで出す。
// @returns { members, dots: { [id]: まとめた人のID[] }, opened: { [id]: 点に戻すときの先頭ID } }
function applyFilter(members, matches, openDots) {
  const kids = {}
  Object.values(members).forEach((m) => {
    if (m.parentId && members[m.parentId]) (kids[m.parentId] ||= []).push(m.id)
  })
  const isRoot = (id) => !members[members[id].parentId]

  // 自身が合う、または配下に合う人がいるなら残す
  const visible = new Set()
  function visit(id) {
    let keep = matches(members[id])
    for (const c of kids[id] || []) if (visit(c)) keep = true
    if (keep) visible.add(id)
    return keep
  }
  Object.keys(members).forEach((id) => { if (isRoot(id)) visit(id) })

  const visibleKids = (id) => (kids[id] || []).filter((c) => visible.has(c))
  const isLink = (id) => !isRoot(id) && !matches(members[id])

  const shown = {}, dots = {}, opened = {}
  visible.forEach((id) => { shown[id] = members[id] })
  visible.forEach((id) => {
    if (!isLink(id)) return
    const parent = members[id].parentId
    if (isLink(parent) && visibleKids(parent).length === 1) return // 上の点にまとめられる
    const group = [id]
    for (;;) {
      const next = visibleKids(group[group.length - 1])
      if (next.length !== 1 || !isLink(next[0])) break
      group.push(next[0])
    }
    if (openDots?.has(id)) {
      group.forEach((g) => { opened[g] = id; shown[g] = { ...members[g], collapsed: false } })
      return
    }
    // 先頭の1人を点として残し、最後の人の子を直接つなぐ
    dots[id] = group
    shown[id] = { ...members[id], collapsed: false }
    group.slice(1).forEach((g) => { delete shown[g] })
    visibleKids(group[group.length - 1]).forEach((c) => { shown[c] = { ...shown[c], parentId: id } })
  })
  return { members: shown, dots, opened }
}

export function computeLayout(members, roleFilter = 'ALL', roleRank = {}, openDots = null) {
  const matches = filterMatcher(roleFilter, roleRank)
  let dots = {}, opened = {}
  if (matches) ({ members, dots, opened } = applyFilter(members, matches, openDots))
  const ids = Object.keys(members)
  if (!ids.length) return { positions: {}, childMap: {}, roots: [], hiddenChildrenMap: {}, parentOf: {}, dots, opened }

  // Build child map: { [id]: { left: id|null, right: id|null } }
  const childMap = {}
  ids.forEach((id) => { childMap[id] = { left: null, right: null } })

  const roots = []
  const parentOf = {} // 表示上の親（点にまとめると実際の親とは変わる）
  ids.forEach((id) => {
    const m = members[id]
    if (!m.parentId || !members[m.parentId]) {
      roots.push(id)
    } else {
      childMap[m.parentId][m.position] = id
      parentOf[id] = m.parentId
    }
  })

  // 折りたたまれたノードの配下を非表示にする
  // - visibleIds: 表示対象のノードID集合
  // - hiddenChildrenMap: 折りたたみ中で非表示の子を持つノード { [id]: count }
  const visibleIds = new Set()
  const hiddenChildrenMap = {}
  const queue = [...roots]
  while (queue.length) {
    const id = queue.shift()
    visibleIds.add(id)
    const m = members[id]
    const { left, right } = childMap[id] || {}
    const childCount = (left ? 1 : 0) + (right ? 1 : 0)
    if (m?.collapsed && childCount > 0) {
      // 配下は非表示。配下の総数を集計
      const allDesc = collectDescendants(childMap, id)
      hiddenChildrenMap[id] = allDesc.filter((d) => !dots[d]).length
    } else {
      if (left) queue.push(left)
      if (right) queue.push(right)
    }
  }

  // 非表示ノードは childMap から外す（レイアウト計算で扱わない）
  Object.keys(childMap).forEach((id) => {
    if (!visibleIds.has(id)) {
      delete childMap[id]
    } else {
      const cm = childMap[id]
      if (cm.left && !visibleIds.has(cm.left))   cm.left  = null
      if (cm.right && !visibleIds.has(cm.right)) cm.right = null
    }
  })

  // Post-order: assign leaf counters, then center parents over children
  const cols = {}
  const tops = {}
  let leafCounter = 0

  // 点は背が低く、前後の間隔も詰める
  const heightOf = (id) => (dots[id] ? DOT_SIZE : NODE_H)

  function process(id, top) {
    tops[id] = top
    const { left, right } = childMap[id]
    const children = [left, right].filter(Boolean)
    const next = top + heightOf(id) + (dots[id] || children.every((c) => dots[c]) ? DOT_GAP_Y : GAP_Y)

    if (!left && !right) {
      cols[id] = leafCounter++
      return
    }

    if (left && right) {
      // 両方いる：通常配置（左右に振り分け）
      process(left, next)
      process(right, next)
      cols[id] = (cols[left] + cols[right]) / 2
    } else {
      // 片側だけ：親と同じ列（真下に縦配置）
      const onlyChild = left ?? right
      process(onlyChild, next)
      cols[id] = cols[onlyChild]
    }
  }

  roots.forEach((rootId, i) => {
    process(rootId, 0)
    if (i < roots.length - 1) leafCounter++ // extra gap between separate trees
  })

  // Convert to pixel positions
  const positions = {}
  ids.forEach((id) => {
    if (cols[id] != null && visibleIds.has(id)) {
      positions[id] = {
        x: cols[id] * (NODE_W + GAP_X),
        y: tops[id],
        h: heightOf(id),
      }
    }
  })

  return { positions, childMap, roots, hiddenChildrenMap, parentOf, dots, opened }
}

// Collect all descendant IDs of a given node
export function collectDescendants(childMap, rootId) {
  const result = []
  const queue = [rootId]
  while (queue.length) {
    const id = queue.shift()
    const { left, right } = childMap[id] || {}
    if (left) { result.push(left); queue.push(left) }
    if (right) { result.push(right); queue.push(right) }
  }
  return result
}

// Compute drop zone position for an empty slot
export function getSlotPos(positions, childMap, parentId, position) {
  const pPos = positions[parentId]
  if (!pPos) return null

  const { left, right } = childMap[parentId] || {}
  const y = pPos.y + NODE_H + GAP_Y

  let x
  if (position === 'left') {
    if (right && positions[right]) {
      x = 2 * pPos.x - positions[right].x
    } else {
      x = pPos.x - NODE_W / 2 - GAP_X   // 子なし: 親の中心から半ノード幅+gap左
    }
  } else {
    if (left && positions[left]) {
      x = 2 * pPos.x - positions[left].x
    } else {
      x = pPos.x + NODE_W / 2 + GAP_X   // 子なし: 親の中心から半ノード幅+gap右
    }
  }

  return { x, y }
}

import { useStore } from './store/useStore.js'
import { useSync } from './store/useSync.js'
import { useAuthUser } from './lib/useAuthUser.js'
import LoginPage from './components/Auth/LoginPage.jsx'
import OrgTree from './components/Tree/OrgTree.jsx'
import DetailPanel from './components/Panel/DetailPanel.jsx'
import ConfirmDialog from './components/UI/ConfirmDialog.jsx'
import InsertMemberModal from './components/UI/InsertMemberModal.jsx'
import ShareFooterCTA from './components/UI/ShareFooterCTA.jsx'
import UpgradeModal from './components/UI/UpgradeModal.jsx'
import RoleManager from './components/UI/RoleManager.jsx'
import ChartListPage from './components/ChartList/ChartListPage.jsx'
import CopySharedChartButton from './components/UI/CopySharedChartButton.jsx'
import PostCopyShareModal from './components/UI/PostCopyShareModal.jsx'
import ConnectionBanner from './components/UI/ConnectionBanner.jsx'
import Spinner from './components/UI/Spinner.jsx'

export default function App() {
  const user           = useStore((s) => s.user)
  const viewMode       = useStore((s) => s.viewMode)
  const currentChartId = useStore((s) => s.currentChartId)
  const confirm        = useStore((s) => s.confirm)
  const shareConfig    = useStore((s) => s.shareConfig)
  const authReady      = useStore((s) => s.authReady)

  useSync()

  // 閲覧モード中は useSync() が store.user を更新しないため、ここだけは
  // auth.currentUser を直接購読して「閲覧者自身がログイン済みか」を判定する。
  const viewerAuthUser = useAuthUser()

  // 閲覧モード（共有リンクからのアクセス）
  if (viewMode === 'view') {
    // shareConfig は非同期で読み込まれる。読み込み中（null）に true 扱いすると
    // Pro共有（branding:false が届く）で「一瞬表示→消える」チラつきが起きるため、
    // 読み込み完了後（shareConfig が確定してから）だけ判定する。
    // すでにログイン済みの閲覧者（ブックマークで開いた等）には登録誘導のCTAは不要。
    const showCTA = !viewerAuthUser && shareConfig != null && shareConfig.branding !== false
    return (
      <div className="relative w-full h-full">
        <OrgTree />
        {shareConfig?.allowCopy && <CopySharedChartButton />}
        {showCTA && <ShareFooterCTA />}
        {confirm && <ConfirmDialog />}
        <ConnectionBanner />
      </div>
    )
  }

  // ログイン確認中（ここでログイン画面を出すと、ログイン済みの人にも一瞬見えてしまう）
  if (!authReady) {
    return (
      <div style={{ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center', background: '#F9FAFB' }}>
        <Spinner size={36} label="読み込み中…" />
      </div>
    )
  }

  // 未ログイン
  if (!user) return <LoginPage />

  // ログイン済み・組織図未選択 → 親画面（リスト）
  if (!currentChartId) {
    return (
      <>
        <ChartListPage />
        {confirm && <ConfirmDialog />}
        <UpgradeModal />
        <RoleManager />
        <ConnectionBanner />
      </>
    )
  }

  // ログイン済み・組織図選択中 → 組織図画面
  return (
    <div className="relative w-full h-full">
      <OrgTree />
      <DetailPanel />
      <InsertMemberModal />
      {confirm && <ConfirmDialog />}
      <UpgradeModal />
      <RoleManager />
      <PostCopyShareModal />
      <ConnectionBanner />
    </div>
  )
}

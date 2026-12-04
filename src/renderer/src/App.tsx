import React from 'react'
import { SessionProvider } from './context/SessionContext'
import { Header } from './components/Header/Header'
import { DualPaneWorkspace } from './components/Workspace/DualPaneWorkspace'
import { StickyNotePad } from './components/Workspace/StickyNotePad'
import { FloatingTransportPill } from './components/Footer/FloatingTransportPill'
import { GlossaryModal } from './components/Modals/GlossaryModal'
import { SettingsModal } from './components/Modals/SettingsModal'
import { AccountPlanModal } from './components/Modals/AccountPlanModal'
import { InteractiveTourOverlay } from './components/Onboarding/InteractiveTourOverlay'

const WorkspaceContent: React.FC = () => {
  return (
    <div className="app-window-canvas relative flex h-screen w-screen flex-col text-text-primary select-none overflow-hidden font-sans">
      {/* UNIFIED APPLE LIQUID GLASS TOP COMMAND BAR */}
      <Header />

      {/* 100% FULL-HEIGHT READING & TRANSLATION CANVAS + NON-OVERLAPPING TOP-LEFT STICKY NOTE RAIL */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <StickyNotePad />
        <main className="flex-1 min-w-0 overflow-hidden flex flex-col">
          <DualPaneWorkspace />
        </main>
      </div>

      {/* DEDICATED NON-OVERLAPPING BOTTOM DOCK: VERSION, SHORTCUTS & TRANSPORT CONTROLS */}
      <FloatingTransportPill />

      {/* MACOS LIQUID GLASS SHEETS: GLOSSARY, SETTINGS & ACCOUNT */}
      <GlossaryModal />
      <SettingsModal />
      <AccountPlanModal />

      {/* INTERACTIVE NEW-ACCOUNT GUIDED WALKTHROUGH OVERLAY */}
      <InteractiveTourOverlay />
    </div>
  )
}

export function App(): React.JSX.Element {
  return (
    <SessionProvider>
      <WorkspaceContent />
    </SessionProvider>
  )
}

export default App

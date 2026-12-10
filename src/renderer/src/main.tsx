import React from 'react'
import ReactDOM from 'react-dom/client'
import './assets/main.css'
import App from './App'
import { TeleprompterHud } from './components/Hud/TeleprompterHud'
import { I18nProvider } from './i18n'

const isHudView =
  typeof window !== 'undefined' &&
  (new URLSearchParams(window.location.search).get('view') === 'hud' ||
    window.location.hash.toLowerCase().includes('hud'))

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <I18nProvider>{isHudView ? <TeleprompterHud /> : <App />}</I18nProvider>
  </React.StrictMode>
)

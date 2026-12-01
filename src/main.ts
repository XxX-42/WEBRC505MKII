import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import './classic-lcd-font.css'
import { inspectBrowserAudioCapabilities } from './audio/browserAudioCapabilities'
import { resolveInitialMode } from './audio/audioModePreference'

function mountPanel() {
  // Subscribing the panel constructs its engine. Check the required constructors before mounting.
  const { outputIssue } = inspectBrowserAudioCapabilities()
  if (outputIssue && (typeof AudioContext !== 'function' || typeof SharedArrayBuffer !== 'function')) {
    const mode = resolveInitialMode()
    if (mode === 'browser' || typeof SharedArrayBuffer !== 'function') {
      const message = document.createElement('p')
      message.setAttribute('role', 'alert')
      message.textContent = mode === 'browser' ? outputIssue.message
        : 'The Native control panel needs SharedArrayBuffer. Use HTTPS or localhost and serve the page with COOP same-origin and COEP require-corp.'
      document.getElementById('app')!.replaceChildren(message)
      return
    }
  }
  createApp(App).mount('#app')
}

mountPanel()

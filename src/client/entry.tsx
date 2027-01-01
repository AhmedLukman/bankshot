import { createRoot } from 'react-dom/client'
import { App } from './main.js'
import { click, wake } from './sound.js'

window.addEventListener('pointerdown', wake)
window.addEventListener('keydown', wake)
window.addEventListener(
  'click',
  (e) => {
    if (e.target instanceof Element && e.target.closest('button')) click()
  },
  true,
)
createRoot(document.getElementById('root')!).render(<App />)

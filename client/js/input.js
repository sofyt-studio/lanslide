// Keyboard and touch input. `intercept(event)` may claim a key before it becomes an action.
// Emits actions:
//   'left' | 'right' | 'soft' | 'cw' | 'ccw' | 'hard' | 'discard' | 'chat' | ['item', slot]
// Left / right / soft repeat while held.

const DAS = 150; // ms before a held sideways key starts repeating
const ARR = 38; // ms between repeats
const SOFT = 38;

const KEYMAP = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowDown: 'soft',
  ArrowUp: 'cw',
  KeyX: 'cw',
  KeyZ: 'ccw',
  ControlLeft: 'ccw',
  ControlRight: 'ccw',
  Space: 'hard',
  KeyD: 'discard',
  KeyT: 'chat',
  Enter: 'chat',
};

export function createInput(onAction, intercept = null) {
  const held = new Map(); // action -> ms until next repeat
  let lastSide = null;

  function press(action) {
    if (held.has(action)) return;
    onAction(action);
    if (action === 'left' || action === 'right') {
      held.set(action, DAS);
      lastSide = action;
    } else if (action === 'soft') {
      held.set(action, SOFT);
    }
  }

  function release(action) {
    held.delete(action);
    if (lastSide === action) lastSide = held.has('left') ? 'left' : held.has('right') ? 'right' : null;
  }

  function releaseAll() {
    held.clear();
    lastSide = null;
  }

  function typing(e) {
    const el = e.target;
    return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
  }

  window.addEventListener('keydown', (e) => {
    if (typing(e) || e.metaKey || e.altKey) return;
    if (intercept && intercept(e)) {
      e.preventDefault();
      return;
    }
    const digit = /^(Digit|Numpad)([1-6])$/.exec(e.code);
    if (digit) {
      e.preventDefault();
      if (!e.repeat) onAction(['item', Number(digit[2])]);
      return;
    }
    const action = KEYMAP[e.code];
    if (!action) return;
    e.preventDefault();
    if (e.repeat) return;
    press(action);
  });

  window.addEventListener('keyup', (e) => {
    const action = KEYMAP[e.code];
    if (action) release(action);
  });

  window.addEventListener('blur', releaseAll);

  return {
    press,
    release,
    releaseAll,
    // Call every frame with the elapsed ms.
    tick(dt) {
      for (const [action, left] of held) {
        if (action !== 'soft' && action !== lastSide) continue; // the newest sideways key wins
        let remaining = left - dt;
        const every = action === 'soft' ? SOFT : ARR;
        let guard = 0;
        while (remaining <= 0 && guard++ < 6) {
          onAction(action, true);
          remaining += every;
        }
        held.set(action, remaining);
      }
    },
    // Wires on-screen buttons: <button data-act="left">.
    bindButtons(root) {
      for (const btn of root.querySelectorAll('[data-act]')) {
        const action = btn.dataset.act;
        btn.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          btn.setPointerCapture?.(e.pointerId);
          press(action);
        });
        const up = () => release(action);
        btn.addEventListener('pointerup', up);
        btn.addEventListener('pointercancel', up);
        btn.addEventListener('contextmenu', (e) => e.preventDefault());
      }
    },
  };
}

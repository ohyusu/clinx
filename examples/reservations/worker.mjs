import { cancel, consume, drop, reconcile, replay } from './store.mjs';
const [mode, id] = process.argv.slice(2);
if (mode === 'serve') {
  const tick = () => {
    reconcile();
    for (let n = 0; n < 32 && consume(); n++) {}
  };
  process.on('disconnect', () => process.exit(0));
  tick();
  setInterval(tick, 500);
} else {
  if (process.env.ROOM_EXERCISE !== 'isolated')
    throw Error('Fault controls require isolated exercise mode');
  function run() {
    if (mode === 'expire') return cancel(id, null, 'expiry');
    if (mode === 'drop') return drop();
    if (mode === 'replay') return replay(id);
    if (mode === 'reconcile') return reconcile();
    if (mode === 'crash') return consume({ crash: true });
    if (mode !== 'reverse' && mode !== 'drain') throw Error('Unknown worker mode');
    const messages = [];
    let row;
    while ((row = consume({ reverse: mode === 'reverse' }))) messages.push(row);
    return { messages };
  }
  console.log(JSON.stringify(run()));
}

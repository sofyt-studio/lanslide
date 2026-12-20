// Glue between a Game and the wire protocol, shared by the browser client and the bots so both
// behave the same on the network.

// Forwards what a Game does to the server. `send` takes a protocol message object.
// Returns a function to call often (every frame or tick) that flushes the throttled piece updates.
//
// Every message is stamped with the round it belongs to (`r`), and field messages with the field
// generation (`g`, bumped by the server on each swap), so the server can drop anything that was
// still in flight when a round ended or a swap replaced the field.
export function wireGame(game, rawSend, { round, pieceHz = 12, now = () => Date.now() } = {}) {
  let pieceDirty = false;
  let lastPieceAt = 0;
  game.net = { round, gen: 0 };
  const send = (msg) => rawSend({ ...msg, r: round });
  const sendField = () => send({ t: 'field', f: game.fieldString(), g: game.net.gen });

  game.on('field', sendField);
  game.on('lines', ({ n }) => send({ t: 'lines', n }));
  game.on('dead', () => {
    send({ t: 'piece', p: null });
    sendField();
    send({ t: 'dead' });
  });
  game.on('piece', () => {
    pieceDirty = true;
  });

  flush.send = send; // for the caller's own round messages (items)
  return flush;

  function flush() {
    if (!pieceDirty || !game.alive) return;
    const t = now();
    if (t - lastPieceAt < 1000 / pieceHz) return;
    lastPieceAt = t;
    pieceDirty = false;
    const a = game.active;
    send({ t: 'piece', p: a ? [a.type, a.rot, a.x, a.y] : null });
  }
}

// Feeds a server message into a Game. Returns true if the message was meant for this game.
export function routeToGame(game, msg, myId) {
  if (msg.t === 'garbage') {
    game.receiveGarbage(msg.n, msg.from);
    return true;
  }
  // A swap gives this player a new field generation; adopt it before the new field goes out.
  if (msg.t === 'item' && msg.f && game.net && Number.isInteger(msg.g)) game.net.gen = msg.g;
  if (msg.t === 'item' && msg.target === myId && !msg.blocked) {
    game.applyItem(msg.code, { from: msg.from, swapField: msg.f });
    return true;
  }
  // The player who fired a swap also has to take the other side's field.
  if (msg.t === 'item' && msg.code === 's' && msg.from === myId && !msg.blocked && msg.f) {
    game.applyItem('s', { from: msg.from, swapField: msg.f });
    return true;
  }
  return false;
}

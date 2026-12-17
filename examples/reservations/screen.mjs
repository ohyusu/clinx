const element = (id) => document.getElementById(id);
const controls = element('controls'),
  room = element('room'),
  day = element('day'),
  start = element('start'),
  duration = element('duration');
const message = element('message'),
  list = element('list'),
  retry = element('retry'),
  alternative = element('alternative');
if (location.hash) {
  sessionStorage.setItem('member', location.hash.slice(1));
  history.replaceState(null, '', '/');
}
window.addEventListener('hashchange', () => {
  if (location.hash) location.reload();
});
const key = sessionStorage.getItem('member');
let expired = false;
const iso = (ms) => new Date(ms).toISOString();
const tomorrow = iso(Date.now() + 86400000).slice(0, 10);
let busy = false,
  checkAgain = false,
  mayResend = false,
  model,
  proposed;
function notice(text, error = false) {
  delete message.dataset.reason;
  message.textContent = text;
  message.dataset.level = error ? 'error' : 'ok';
}
function input() {
  return { day: day.value, start: start.value, duration: duration.value, room: room.value };
}
function retain() {
  if (model) sessionStorage.setItem('input-' + model.owner, JSON.stringify(input()));
}
function pending() {
  return model ? JSON.parse(sessionStorage.getItem('pending-' + model.owner) || 'null') : null;
}
function store(value) {
  mayResend = false;
  if (value) sessionStorage.setItem('pending-' + model.owner, JSON.stringify(value));
  else sessionStorage.removeItem('pending-' + model.owner);
}
function show() {
  if (!model) return;
  element('member').textContent = model.owner;
  element('balance').textContent =
    model.remaining + (model.remaining === 1 ? ' credit' : ' credits');
  element('agenda-date').textContent = day.value + ' · UTC';
  list.replaceChildren();
  const rows = model.reservations.filter(
    (r) =>
      r.state !== 'cancelled' &&
      r.start.slice(0, 10) <= day.value &&
      r.end > day.value + 'T00:00:00.000Z',
  );
  for (const row of rows) {
    const item = document.createElement('li'),
      details = document.createElement('div');
    item.dataset.booking = row.id;
    for (const [tag, text] of [
      ['strong', row.room],
      [
        'span',
        row.start.slice(11, 16) +
          ' – ' +
          row.end.slice(11, 16) +
          (row.start.slice(0, 10) !== row.end.slice(0, 10) ? ' (next day)' : ''),
      ],
      [
        'small',
        row.state === 'cancelling'
          ? 'Cancellation pending'
          : row.mine
            ? 'Your reservation'
            : 'Reserved',
      ],
    ]) {
      const child = document.createElement(tag);
      child.textContent = text;
      details.append(child);
    }
    item.append(details);
    if (row.mine && row.state === 'booked') {
      const button = document.createElement('button');
      button.className = 'outline';
      button.textContent = 'Cancel';
      button.setAttribute('aria-label', 'Cancel ' + row.room + ' ' + row.start.slice(11, 16));
      button.onclick = () => mutate({ kind: 'cancel', input: { id: row.id } });
      button.disabled = !!pending() || busy || expired;
      item.append(button);
    }
    list.append(item);
  }
  element('empty').hidden = rows.length > 0;
  retry.hidden = !pending();
  retry.disabled = busy || expired;
  retry.textContent = mayResend ? 'Send saved request' : 'Check original request';
  element('refresh').disabled = busy;
  controls.disabled = busy || expired || !!pending();
}
async function request(path, body) {
  const res = await fetch('/api/' + path, {
    cache: 'no-store',
    signal: AbortSignal.timeout(6000),
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  expired = res.status === 401;
  if (expired) throw Error('Open the private member link printed by the server.');
  if (res.status >= 500) throw Error('The service is unavailable.');
  return { ok: res.ok, value: await res.json() };
}
let timer;
function settled(id) {
  return (
    model.reservations.some((r) => r.mine && r.id === id && r.state === 'cancelled') &&
    model.ledger
      .filter((e) => e.booking === id)
      .map((e) => e.delta)
      .join(',') === '-1,1'
  );
}
function checkOriginal() {
  mayResend = false;
  const operation = pending();
  if (!operation) return;
  const saved = operation.input;
  const row = model.reservations.find((r) => r.mine && r.id === saved.id);
  const match =
    row && saved.room === row.room && saved.start === row.start && saved.end === row.end;
  if ((operation.kind === 'book' && row && !match) || (operation.kind === 'cancel' && !row)) {
    notice('Could not match the original reservation. Check your account and refresh.', true);
    return;
  }
  if (!row || (operation.kind === 'cancel' && row.state === 'booked')) {
    mayResend = true;
    notice('No matching change found. You can send the same request again.');
    return;
  }
  if (row.state === 'cancelled' && !settled(saved.id)) {
    notice('Waiting for credit confirmation. Refresh to check again.');
    return;
  }
  store(null);
  if (row.state === 'cancelled') notice('Cancelled. Credit restored.');
  else if (row.state === 'cancelling')
    notice('Cancellation pending. Waiting for credit confirmation.');
  else notice('Reservation confirmed.');
}
async function read() {
  const data = await request('state');
  if (!data.ok || (model && model.owner !== data.value.owner)) throw Error('Schedule unavailable.');
  if (!model) {
    const saved = JSON.parse(sessionStorage.getItem('input-' + data.value.owner) || '{}');
    for (const name of data.value.rooms) room.add(new Option(name, name));
    if (data.value.rooms.includes(saved.room)) room.value = saved.room;
    day.value = saved.day || tomorrow;
    day.min = iso(Date.now()).slice(0, 10);
    start.value = saved.start || '10:00';
    duration.value = saved.duration || '30';
  }
  const waiting = model?.reservations.filter((r) => r.state === 'cancelling' && r.mine) ?? [];
  model = data.value;
  clearTimeout(timer);
  if (!document.hidden && model.reservations.some((r) => r.state === 'cancelling' && r.mine))
    timer = setTimeout(refresh, 750);
  if (pending()) checkOriginal();
  else if (waiting.some((r) => settled(r.id))) notice('Cancelled. Credit restored.');
  else if (message.dataset.reason === 'disconnected') notice('Schedule updated.');
}
function disconnected() {
  mayResend = false;
  if (expired) {
    notice('Open a current private member link from the running server.', true);
    return;
  }
  notice(
    pending()
      ? 'Result unknown. Check the original request before resending.'
      : key
        ? 'Schedule unavailable. Your input is kept. Try Refresh.'
        : 'Open a private link printed by the server.',
    true,
  );
  message.dataset.reason = 'disconnected';
}
function done() {
  busy = false;
  show();
  if (checkAgain) {
    checkAgain = false;
    queueMicrotask(refresh);
  }
}
async function refresh() {
  if (busy) {
    checkAgain = true;
    return;
  }
  busy = true;
  show();
  try {
    await read();
  } catch {
    disconnected();
  } finally {
    done();
  }
}
async function mutate(operation, recover = false) {
  if (busy || (!recover && pending())) return;
  busy = true;
  alternative.hidden = true;
  if (!recover) store(operation);
  show();
  try {
    if (recover) {
      // Even after a reconnect or a prior successful check, query immediately before sending.
      await read();
      if (!mayResend || pending()?.input.id !== operation.input.id) return;
      mayResend = false;
    }
    const result = await request(operation.kind, operation.input);
    if (!result.ok) {
      store(null);
      if (result.value.error === 'busy') {
        proposed = result.value.alternative;
        alternative.hidden = false;
        notice(
          'Already reserved. Next opening ' +
            proposed.start.slice(0, 16).replace('T', ' ') +
            ' UTC.',
          true,
        );
      } else
        notice(
          result.value.error === 'no-credit'
            ? 'No credits left. Cancel an existing reservation first.'
            : 'Check the time and your access, then try again.',
          true,
        );
    }
    // A transport success still needs an observation of the original booking and balance.
    await read();
  } catch {
    disconnected();
  } finally {
    done();
  }
}
element('form').onsubmit = (event) => {
  event.preventDefault();
  const when = Date.parse(day.value + 'T' + start.value + ':00Z');
  retain();
  mutate({
    kind: 'book',
    input: {
      room: room.value,
      id: crypto.randomUUID(),
      start: iso(when),
      end: iso(when + Number(duration.value) * 60000),
    },
  });
};
element('form').oninput = () => {
  retain();
  alternative.hidden = true;
  show();
};
alternative.onclick = () => {
  day.value = proposed.start.slice(0, 10);
  start.value = proposed.start.slice(11, 16);
  alternative.hidden = true;
  retain();
  show();
  element('submit').focus();
};
retry.onclick = () => {
  const saved = pending();
  if (!saved) return;
  if (mayResend) mutate(saved, true);
  else refresh();
};
element('refresh').onclick = refresh;
window.addEventListener('offline', () => {
  clearTimeout(timer);
  disconnected();
  show();
});
window.addEventListener('online', refresh);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) refresh();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
refresh();

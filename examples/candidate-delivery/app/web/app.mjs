export function decode(payload) {
  if (payload.protocol !== 1) throw new Error('The page and service versions do not match.');
  return { items: payload.items, total: payload.items.length };
}

if (typeof document !== 'undefined') {
  const status = document.querySelector('#status');
  fetch('/api/items')
    .then((response) => {
      if (!response.ok) throw new Error('The item service is unavailable.');
      return response.json();
    })
    .then(decode)
    .then(({ items, total }) => {
      const list = document.querySelector('#items');
      for (const item of items) {
        const entry = document.createElement('li');
        entry.textContent = item.title;
        list.append(entry);
      }
      status.textContent = `${total} pending items`;
    })
    .catch((error) => {
      status.textContent = error.message;
    });
}

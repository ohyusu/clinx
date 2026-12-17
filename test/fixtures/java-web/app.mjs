export function decode(payload) {
  if (payload.protocol !== 1) throw new Error('The page and service versions do not match.');
  return { items: payload.items, total: payload.total };
}

if (typeof document !== 'undefined') {
  const form = document.querySelector('#filters');
  const list = document.querySelector('#items');
  const status = document.querySelector('#status');
  let page = 1;
  let generation = 0;
  async function load() {
    const current = ++generation;
    const url = new URL('/api/items', location.href);
    url.searchParams.set('page', String(page));
    url.searchParams.set('size', '1');
    // Baseline defect: the existing tier control is not sent.
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error('The item service is unavailable.');
      const { items, total } = decode(await response.json());
      if (current !== generation) return;
      list.replaceChildren();
      for (const item of items) {
        const entry = document.createElement('li');
        entry.dataset.id = item.id;
        entry.textContent = item.title;
        list.append(entry);
      }
      status.textContent = `${total} matching items`;
      status.dataset.total = String(total);
    } catch (error) {
      if (current !== generation) return;
      list.replaceChildren();
      delete status.dataset.total;
      status.textContent = error.message;
    } finally {
      if (current === generation) status.dataset.render = String(current);
    }
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    page = 1;
    void load();
  });
  document.querySelector('#next').addEventListener('click', () => {
    page++;
    void load();
  });
  void load();
}

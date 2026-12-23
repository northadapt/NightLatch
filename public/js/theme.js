// loaded in <head> so there's no flash of the wrong theme
(() => {
  let saved = null;
  try { saved = localStorage.getItem('theme'); } catch {}
  document.documentElement.dataset.theme = ['light', 'dark'].includes(saved) ? saved : matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  if (window.macApp) document.documentElement.classList.add('in-app');
})();

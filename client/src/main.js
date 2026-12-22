if (location.search === '?preview') {
  import('./app.js');
  const link = document.createElement('a');
  link.href = '/';
  link.className = 'back-live';
  link.textContent = 'Exit sample tour →';
  document.body.prepend(link);
} else {
  import('./live.js');
}

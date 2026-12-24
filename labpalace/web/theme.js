// Runs before anything is drawn, so the page never flashes in the colours that were not chosen.
try { const { theme } = JSON.parse(localStorage.getItem('labpalace') || '{}'); if (theme) document.documentElement.dataset.theme = theme; } catch { /* storage is off: follow the computer */ }

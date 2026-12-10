(() => {
  const root = document.documentElement;
  const button = document.getElementById("theme-toggle");
  if (!button) return;
  const readTheme = () => {
    try { return localStorage.getItem("fantahub-theme"); } catch { return null; }
  };
  const saveTheme = value => {
    try { localStorage.setItem("fantahub-theme", value); } catch { /* storage may be unavailable */ }
  };
  const applyTheme = value => {
    const theme = value === "light" ? "light" : "dark";
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    button.textContent = theme === "dark" ? "☼ Tema chiaro" : "☾ Tema scuro";
    button.setAttribute("aria-label", theme === "dark" ? "Attiva il tema chiaro" : "Attiva il tema scuro");
    button.setAttribute("aria-pressed", String(theme === "light"));
    button.title = theme === "dark" ? "Passa al tema chiaro" : "Passa al tema scuro";
  };
  applyTheme(readTheme() || "dark");
  button.addEventListener("click", () => {
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    saveTheme(next);
  });
})();
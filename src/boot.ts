import "./old-mac";
import "./style.css";

// A start that fails must say so. Without this, the window opens and its buttons do nothing.
import("./main").catch((e: unknown) => {
  console.error(e);
  const box = document.createElement("div");
  box.className = "broken";
  const title = document.createElement("h1");
  title.textContent = "TexFarm could not start";
  const help = document.createElement("p");
  help.textContent = "Please send us this text and the version of your system: github.com/SciFarmers/TexFarm/issues";
  const detail = document.createElement("pre");
  detail.textContent = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
  box.append(title, help, detail);
  document.body.replaceChildren(box);
});

// Browser entry point for the Harvest Map dashboard.
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";

const root = document.getElementById("root");
if (root !== null) {
  createRoot(root).render(<App />);
}

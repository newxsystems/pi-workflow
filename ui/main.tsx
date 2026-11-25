// The browser entry: mount the shell and route links without a page load.
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { installLinkRouting } from "./router.ts";

const root = document.getElementById("root");
if (root === null) throw new Error("The page has no #root");
installLinkRouting();
createRoot(root).render(<App />);

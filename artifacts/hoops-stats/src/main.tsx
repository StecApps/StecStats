import { createRoot } from "react-dom/client";
import App from "./App";
import { watchForInstallPrompt } from "./lib/installedApp";
import "./index.css";

watchForInstallPrompt();

createRoot(document.getElementById("root")!).render(<App />);

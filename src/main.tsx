import "./lib/installClickHandlers.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App.tsx";
import { ActionProvider } from "./components/Actions.tsx";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ActionProvider>
      <App />
    </ActionProvider>
  </StrictMode>
);

import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/playfair-display/latin-600.css";
import "@fontsource/playfair-display/latin-700.css";
import "./styles.css";
import { createRoot } from "react-dom/client";
import App from "./App";
import { api } from "./api";

// Test hook: only when running outside Claude (local stand-in database).
if (!(window as any).claude) (window as any).__api = api;

createRoot(document.getElementById("root")!).render(<App />);

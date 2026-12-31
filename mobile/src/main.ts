import { mount } from "svelte";
import "@fontsource/lato/400.css";
import "@fontsource/lato/700.css";
import "./app.css";
import App from "./App.svelte";

const app = mount(App, { target: document.getElementById("app")! });

export default app;

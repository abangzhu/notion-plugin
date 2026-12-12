import { initDrawer } from "./ui";
import { observeFeishuEdits } from "./feishu-extractor";
import { detectPlatform } from "./platform";

if (detectPlatform() === "feishu") observeFeishuEdits();
const drawer = initDrawer();

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "toggleDrawer") {
    drawer.toggleDrawer();
  }
});

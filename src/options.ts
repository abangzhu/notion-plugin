import { normalizeConfig, readConfig, saveConfig, validateEndpoint, type Config } from "./credentials";
import { TRANSLATION_MODELS, TARGET_LANGUAGE_OPTIONS, TARGET_AUDIENCE_OPTIONS, STYLE_PRESET_OPTIONS, IMAGE_MODELS } from "./translation-config";
import { DEFAULT_FORMATTING_INSTRUCTIONS } from "./formatting";
import { DEFAULT_ILLUSTRATION_STYLE_PROMPT } from "./illustration";

const form = document.querySelector("form")!;
const status = document.querySelector<HTMLElement>("footer span")!;
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
const report = (text: string, error = false) => {
  status.textContent = text;
  status.dataset.error = String(error);
};
const options = (id: string, values: readonly { value?: string; id?: string; label: string }[]) => {
  const target = document.getElementById(id)!;
  for (const option of values) target.append(new Option(option.label, option.value ?? option.id));
};
options("targetLanguage", TARGET_LANGUAGE_OPTIONS);
options("audience", TARGET_AUDIENCE_OPTIONS);
options("stylePreset", STYLE_PRESET_OPTIONS);
options("models", TRANSLATION_MODELS);
options("imageModel", IMAGE_MODELS);

const populate = (cfg: Config) => {
  const { formatting, translation, illustration } = cfg;
  const values = {
    ...translation, aggressiveness: formatting.aggressiveness, instructions: formatting.extraInstructions,
    imageModel: illustration.model, maxImages: illustration.maxImages, stylePrompt: illustration.stylePrompt
  };
  if (!IMAGE_MODELS.some(model => model.id === illustration.model)) {
    options("imageModel", [{ id: illustration.model, label: illustration.model }]);
  }
  for (const [id, value] of Object.entries(values)) {
    if (document.getElementById(id)) field(id).value = String(value);
  }
};

const collect = (cfg: Config) => {
  const translationSettings = Object.fromEntries(Object.keys(cfg.translation).map(id => {
    const input = field(id);
    const fallback = cfg.translation[id as keyof Config["translation"]];
    return [id, input ? (input.type === "number" ? input.valueAsNumber : input.value) : fallback];
  }));
  const result = normalizeConfig({
    translationSettings,
    formattingSettings: { ...cfg.formatting, aggressiveness: field("aggressiveness").value, extraInstructions: field("instructions").value },
    illustrationSettings: { model: field("imageModel").value, stylePrompt: field("stylePrompt").value, maxImages: field("maxImages").valueAsNumber }
  });
  validateEndpoint(result.translation.baseURL);
  return result;
};

const showKey = (visible: boolean) => {
  field("apiKey").type = visible ? "text" : "password";
  button("reveal").textContent = visible ? "隐藏" : "显示";
};
button("reveal").onclick = () => showKey(field("apiKey").type === "password");
window.addEventListener("blur", () => showKey(false));
form.oninput = () => report("更改尚未保存");
for (const [name, id, value] of [
  ["Format", "instructions", DEFAULT_FORMATTING_INSTRUCTIONS],
  ["Style", "stylePrompt", DEFAULT_ILLUSTRATION_STYLE_PROMPT]
]) {
  button("reset" + name).onclick = () => {
    field(id).value = value;
    report("已恢复默认，保存后生效");
  };
  button("copy" + name).onclick = () => {
    void navigator.clipboard.writeText(field(id).value).then(() => report("已复制提示词")).catch(() => report("复制失败", true));
  };
}

void readConfig().then(cfg => {
  populate(cfg);
  document.querySelector("fieldset")!.disabled = false;
  const submit = document.querySelector<HTMLButtonElement>("button[type=submit]")!;
  submit.disabled = false;
  form.onsubmit = async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const next = collect(cfg);
      await saveConfig(next);
      cfg = next;
      populate(cfg);
      showKey(false);
      report("已保存，返回文章即可使用");
    } catch {
      report("无法保存，请检查 HTTPS 网关地址或本机服务地址", true);
    } finally {
      submit.disabled = false;
    }
  };
  button("test").onclick = async () => {
    button("test").disabled = true;
    try {
      const settings = collect(cfg).translation;
      if (!settings.apiKey) return report("请先填写 API Key", true);
      report("正在测试连接…");
      const result = await chrome.runtime.sendMessage({ type: "n2w/test", settings });
      report(result.message, !result.success);
    } catch {
      report("连接失败，请检查网关地址与扩展状态", true);
    } finally {
      button("test").disabled = false;
    }
  };
}).catch(() => report("未能读取设置，请重新打开本页", true));

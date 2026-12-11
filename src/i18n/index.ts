import i18n from "i18next";
import { initReactI18next } from "react-i18next";

type Language = "zh" | "zh-TW" | "en" | "ja";

const DEFAULT_LANGUAGE: Language = "zh";
const LANGUAGE_STORAGE_KEY = "session2md-language";

/** 按语言按需加载，首屏只拉当前语言和 en fallback。 */
const LOCALE_LOADERS: Record<Language, () => Promise<{ default: unknown }>> = {
  en: () => import("./locales/en.json"),
  ja: () => import("./locales/ja.json"),
  zh: () => import("./locales/zh.json"),
  "zh-TW": () => import("./locales/zh-TW.json"),
};

const localeLoads = new Map<Language, Promise<unknown>>();

export const ensureLocaleLoaded = async (language: Language): Promise<void> => {
  if (i18n.hasResourceBundle(language, "translation")) {
    const bundle = i18n.getResourceBundle(language, "translation");
    if (bundle && Object.keys(bundle as object).length > 0) return;
  }

  let pending = localeLoads.get(language);
  if (!pending) {
    pending = LOCALE_LOADERS[language]()
      .then((module) => module.default)
      .finally(() => {
        localeLoads.delete(language);
      });
    localeLoads.set(language, pending);
  }
  const resource = await pending;
  i18n.addResourceBundle(language, "translation", resource, true, true);
};

const getInitialLanguage = (): Language => {
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
      if (
        stored === "zh" ||
        stored === "zh-TW" ||
        stored === "en" ||
        stored === "ja"
      ) {
        return stored;
      }
    } catch (error) {
      console.warn("[i18n] Failed to read stored language preference", error);
    }
  }

  const navigatorLang =
    typeof navigator !== "undefined"
      ? (navigator.language?.toLowerCase() ??
        navigator.languages?.[0]?.toLowerCase())
      : undefined;

  if (navigatorLang === "zh") {
    return "zh";
  }

  if (
    navigatorLang?.startsWith("zh-tw") ||
    navigatorLang?.startsWith("zh-hk") ||
    navigatorLang?.startsWith("zh-mo") ||
    navigatorLang?.startsWith("zh-hant")
  ) {
    return "zh-TW";
  }

  if (navigatorLang?.startsWith("zh")) {
    return "zh";
  }

  if (navigatorLang?.startsWith("ja")) {
    return "ja";
  }

  if (navigatorLang?.startsWith("en")) {
    return "en";
  }

  return DEFAULT_LANGUAGE;
};

const initialLanguage = getInitialLanguage();

/**
 * 首帧前加载当前语言；调用方 await 后再渲染，避免界面先闪一遍 key。
 * 四套语言包 key 集合一致（locale coverage 测试覆盖），不需要预加载 en fallback。
 */
export const i18nReady: Promise<void> = i18n
  .use(initReactI18next)
  .init({
    lng: initialLanguage,
    fallbackLng: "en",
    resources: {},
    load: "currentOnly",
    partialBundledLanguages: true,
    interpolation: {
      escapeValue: false,
    },
    react: {
      useSuspense: false,
    },
    debug: false,
  })
  .then(async () => {
    await ensureLocaleLoaded(initialLanguage);
  });

export default i18n;

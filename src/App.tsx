import { ArrowLeft, Settings, SlidersHorizontal } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverTip } from "@/components/ui/hover-tip";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useAppUpdate } from "@/hooks/useAppUpdate";
import { cn } from "@/lib/utils";
import { useSession2mdSettingsQuery } from "@/lib/query/session2mdSettings";
import { sessionMenuItemClass } from "@/components/sessions/sessionMenu";
import { useReaderT } from "@/components/sessions/reader/i18n";
import type { ReaderFilter } from "@/components/sessions/reader/turns";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

const SessionManagerPage = lazy(() =>
  import("@/components/sessions/SessionManagerPage").then((module) => ({
    default: module.SessionManagerPage,
  })),
);
const Session2mdSettingsPage = lazy(() =>
  import("@/components/session-settings/Session2mdSettingsPage").then(
    (module) => ({ default: module.Session2mdSettingsPage }),
  ),
);
const AppUpdateDialog = lazy(() =>
  import("@/components/session-settings/AppUpdateDialog").then((module) => ({
    default: module.AppUpdateDialog,
  })),
);
const AutoUpdatePreferenceDialog = lazy(() =>
  import("@/components/session-settings/AutoUpdatePreferenceDialog").then(
    (module) => ({ default: module.AutoUpdatePreferenceDialog }),
  ),
);

// 阅读页的视图偏好提到了顶栏，属于全局设置，跨会话（也跨重启）沿用
const VIEW_FILTER_STORAGE_KEY = "session2md.readerView.filter";
const EXPAND_ALL_STORAGE_KEY = "session2md.readerView.expandAll";
const SHOW_INJECTED_STORAGE_KEY = "session2md.readerView.showInjected";

const readStoredFilter = (): ReaderFilter => {
  if (typeof window === "undefined") return "all";
  try {
    const value = window.localStorage.getItem(VIEW_FILTER_STORAGE_KEY);
    return value === "conversation" || value === "changes" ? value : "all";
  } catch {
    return "all";
  }
};

const readStoredFlag = (key: string) => {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};

const store = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 隐私模式等写不了 localStorage：只在本次生效
  }
};

function PageLoading() {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="flex h-full items-center justify-center text-body text-fg-2"
    >
      {t("common.loading", { defaultValue: "加载中…" })}
    </div>
  );
}

function App() {
  const { t } = useTranslation();
  const rt = useReaderT();
  const [page, setPage] = useState<"sessions" | "settings">("sessions");
  // 会话页在进出设置页时保持挂载；把选中的会话提到这里，页面万一重建还能回到同一个
  const [selectedSessionKey, setSelectedSessionKey] = useState<string | null>(
    null,
  );
  const [filter, setFilter] = useState<ReaderFilter>(readStoredFilter);
  const [expandAll, setExpandAll] = useState(() =>
    readStoredFlag(EXPAND_ALL_STORAGE_KEY),
  );
  const [showInjected, setShowInjected] = useState(() =>
    readStoredFlag(SHOW_INJECTED_STORAGE_KEY),
  );
  const isSettingsPage = page === "settings";
  const { data: settings } = useSession2mdSettingsQuery();
  const appUpdate = useAppUpdate(settings?.autoCheckUpdates);
  const pendingAutoUpdatePreference =
    settings?.autoCheckUpdates === null ? settings : null;

  useEffect(() => {
    store(VIEW_FILTER_STORAGE_KEY, filter);
  }, [filter]);

  useEffect(() => {
    store(EXPAND_ALL_STORAGE_KEY, expandAll ? "1" : "0");
  }, [expandAll]);

  useEffect(() => {
    store(SHOW_INJECTED_STORAGE_KEY, showInjected ? "1" : "0");
  }, [showInjected]);

  return (
    <div className="flex h-screen min-h-0 flex-col overflow-hidden bg-background text-foreground">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b px-5">
        <div className="flex size-7 items-center justify-center rounded-md bg-[#0e766e]">
          {/* 纸面与折角用实色填充（无描边），下载箭头仍是描边 */}
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"
              fill="#f8fafc"
            />
            <path d="M15 2H14V6A2 2 0 0 0 16 8H20V7Z" fill="#98f6e4" />
            <g
              stroke="#f97316"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 18v-6" />
              <path d="m9 15 3 3 3-3" />
            </g>
          </svg>
        </div>
        <h1 className="text-sm font-semibold">Session2md</h1>
        <span className="text-muted-foreground">/</span>
        <span className="text-sm text-muted-foreground">
          {isSettingsPage
            ? t("sessionSettings.title")
            : t("sessionManager.title")}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {!isSettingsPage && (
            <>
              <SegmentedControl<ReaderFilter>
                size="sm"
                aria-label={rt("filterLabel")}
                value={filter}
                onValueChange={setFilter}
                items={[
                  { value: "all", label: rt("filterAll") },
                  { value: "conversation", label: rt("filterChat") },
                  { value: "changes", label: rt("filterChanges") },
                ]}
              />
              <DropdownMenu>
                <HoverTip content={rt("viewOptions")}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={rt("viewOptions")}
                    >
                      <SlidersHorizontal className="size-4" strokeWidth={1.5} />
                    </Button>
                  </DropdownMenuTrigger>
                </HoverTip>
                <DropdownMenuContent
                  align="end"
                  className="w-[220px] rounded-panel p-1 shadow-v7-md"
                >
                  <DropdownMenuCheckboxItem
                    // 左边留出勾选标记的位置，避免和文字重叠
                    className={cn(sessionMenuItemClass, "ps-8")}
                    checked={expandAll}
                    onCheckedChange={(value) => setExpandAll(value === true)}
                    onSelect={(event) => event.preventDefault()}
                  >
                    {rt("expandAllTimelines")}
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuCheckboxItem
                    className={cn(sessionMenuItemClass, "ps-8")}
                    checked={showInjected}
                    onCheckedChange={(value) => setShowInjected(value === true)}
                    onSelect={(event) => event.preventDefault()}
                  >
                    {rt("injectedToggle")}
                  </DropdownMenuCheckboxItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={
                    isSettingsPage
                      ? t("sessionSettings.backToSessions")
                      : t("common.settings")
                  }
                  onClick={() =>
                    setPage(isSettingsPage ? "sessions" : "settings")
                  }
                >
                  {isSettingsPage ? (
                    <ArrowLeft className="size-4" />
                  ) : (
                    <Settings className="size-4" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {isSettingsPage
                  ? t("sessionSettings.backToSessions")
                  : t("common.settings")}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
      </header>
      <main className="relative min-h-0 flex-1 overflow-hidden">
        {/* 设置页只盖住会话页，不卸载它：搜索、筛选、分组、选中会话、正文
            滚动位置和索引进度都留在原处，返回时不必重扫磁盘或重建正文索引。
            用 visibility 而不是 display:none，避免隐藏期间丢掉滚动位置。 */}
        <div
          className={cn("absolute inset-0", isSettingsPage && "invisible")}
          data-page="sessions"
        >
          <Suspense fallback={<PageLoading />}>
            <SessionManagerPage
              filter={filter}
              expandAll={expandAll}
              showInjected={showInjected}
              initialSelectedKey={selectedSessionKey}
              onSelectedKeyChange={setSelectedSessionKey}
            />
          </Suspense>
        </div>
        {isSettingsPage && (
          <div className="absolute inset-0" data-page="settings">
            <Suspense fallback={<PageLoading />}>
              <Session2mdSettingsPage update={appUpdate} />
            </Suspense>
          </div>
        )}
      </main>
      <Suspense fallback={null}>
        {pendingAutoUpdatePreference && (
          <AutoUpdatePreferenceDialog settings={pendingAutoUpdatePreference} />
        )}
        {appUpdate.startupUpdateInfo && (
          <AppUpdateDialog
            update={appUpdate.startupUpdateInfo}
            currentVersion={appUpdate.currentVersion}
            onDismiss={appUpdate.dismissStartupUpdate}
            onSkipVersion={appUpdate.skipStartupUpdate}
          />
        )}
      </Suspense>
    </div>
  );
}

export default App;

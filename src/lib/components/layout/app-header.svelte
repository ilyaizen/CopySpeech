<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { page } from "$app/state";
  import { _ } from "svelte-i18n";
  import { invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import { isTauri } from "#lib/services/tauri.js";
  import type { AppConfig } from "#lib/types";
  import { isHistoryEffective } from "#lib/experimental-gates";
  import { Menu as MenuIcon, X } from "@lucide/svelte";
  import { buttonVariants } from "#lib/components/ui/button/index.js";
  import {
    Drawer,
    DrawerClose,
    DrawerContent,
    DrawerTitle,
    DrawerTrigger
  } from "#lib/components/ui/drawer/index.js";
  import { cn } from "#lib/utils.js";

  let historyEnabled = $state(false);
  let unlistenConfig: (() => void) | null = null;
  let destroyed = false;
  let fetchSeq = 0;
  // xs screens (under 40rem / sm): the tagline and the nav links fold into this drawer.
  let menuOpen = $state(false);

  async function updateConfig() {
    const seq = ++fetchSeq;
    try {
      const config = await invoke<AppConfig>("get_config");
      if (destroyed || seq !== fetchSeq) return;
      historyEnabled = isHistoryEffective(config);
    } catch {
      // Ignore errors
    }
  }

  onMount(async () => {
    if (!isTauri) return;
    updateConfig();
    try {
      const unlisten = await listen("config-changed", () => {
        updateConfig();
      });
      if (destroyed) {
        unlisten();
      } else {
        unlistenConfig = unlisten;
      }
    } catch {
      // Ignore listener errors
    }
  });

  onDestroy(() => {
    destroyed = true;
    if (unlistenConfig) {
      unlistenConfig();
      unlistenConfig = null;
    }
  });

  // A navigation always closes the drawer, however it was started.
  $effect(() => {
    void page.url.pathname;
    menuOpen = false;
  });

  const navItems = $derived([
    {
      id: "generate",
      label: $_("header.play"),
      href: "/"
    },
    ...(historyEnabled
      ? [
          {
            id: "history",
            label: $_("header.history"),
            href: "/history"
          }
        ]
      : []),
    {
      id: "voices",
      label: $_("header.voices"),
      href: "/voices"
    },
    {
      id: "engines",
      label: $_("header.engines"),
      href: "/engines"
    },
    {
      id: "settings",
      label: $_("header.settings"),
      href: "/settings"
    }
  ]);

  function isActiveHref(href: string): boolean {
    return page.url.pathname === href || (href !== "/" && page.url.pathname.startsWith(`${href}/`));
  }
</script>

<header class="app-surface border-border z-50 border-b" data-testid="app-header">
  <Drawer bind:open={menuOpen} direction="right">
    <div
      class="xs:px-4 xs:py-3 flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3 px-3 py-1.5 sm:px-6"
    >
      <div class="flex items-center gap-3">
        <a href={page.url.pathname === "/" ? undefined : "/"} class="flex items-center gap-3">
          <img
            src="/app-logo.svg"
            alt={$_("app.logoAlt")}
            class="xs:h-10 xs:w-10 h-8 w-8 object-contain"
          />
          <div>
            <h1 class="text-foreground app-brand xs:text-xl text-lg font-semibold tracking-tight">
              CopySpeech
            </h1>
            <p class="text-muted-foreground xs:block hidden text-xs">{$_("header.tagline")}</p>
          </div>
        </a>
      </div>
      <div class="xs:block hidden max-w-full min-w-0">
        <nav aria-label={$_("header.navAria")} class="flex flex-wrap items-center gap-1">
          {#each navItems as item}
            {let isActive = $derived(isActiveHref(item.href))}
            <a
              href={isActive ? undefined : item.href}
              data-testid="nav-{item.id}"
              class="app-nav-link focus-visible:ring-ring inline-flex min-h-11 items-center justify-center rounded-md px-2 font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:outline-none {isActive
                ? 'text-foreground'
                : 'text-muted-foreground hover:text-foreground'}"
              aria-current={isActive ? "page" : undefined}
            >
              {item.label}
            </a>
          {/each}
        </nav>
      </div>
      <DrawerTrigger
        class={cn(
          buttonVariants({ variant: "ghost", size: "icon" }),
          "text-foreground xs:hidden ms-auto size-9"
        )}
        aria-label={$_("header.menu")}
      >
        <MenuIcon class="size-5" />
      </DrawerTrigger>
    </div>

    <DrawerContent>
      <DrawerTitle class="sr-only">{$_("header.menu")}</DrawerTitle>
      <div class="flex shrink-0 items-center justify-between py-3 ps-4 pe-2">
        <span class="settings-category">{$_("header.menu")}</span>
        <DrawerClose
          aria-label={$_("common.close")}
          class="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex size-9 items-center justify-center rounded-sm focus-visible:ring-2"
        >
          <X size={16} />
        </DrawerClose>
      </div>
      <nav
        aria-label={$_("header.navAria")}
        class="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pb-3"
      >
        {#each navItems as item}
          {let isActive = $derived(isActiveHref(item.href))}
          <a
            href={isActive ? undefined : item.href}
            data-testid="menu-nav-{item.id}"
            class="settings-nav-button focus-visible:ring-ring flex min-h-11 items-center rounded-md px-3 font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none {isActive
              ? 'text-foreground bg-muted'
              : 'text-muted-foreground hover:text-foreground'}"
            aria-current={isActive ? "page" : undefined}
            onclick={() => (menuOpen = false)}
          >
            {item.label}
          </a>
        {/each}
      </nav>
    </DrawerContent>
  </Drawer>
</header>

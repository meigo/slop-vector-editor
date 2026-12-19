<script lang="ts">
  import {
    Brush,
    Circle,
    Hand,
    MousePointer2,
    Pipette,
    Pentagon,
    PenTool,
    Slash,
    SplinePointer,
    Square,
    Type,
  } from "@lucide/svelte";
  import type { LucideIcon } from "@lucide/svelte";
  import { app, setTool } from "../state/appState.svelte";
  import type { ToolId } from "../tools/types";
  import GradientIcon from "./icons/GradientIcon.svelte";
  import WarpIcon from "./icons/WarpIcon.svelte";

  const TOOL_BUTTONS: { id: ToolId; label: string; key: string; icon: LucideIcon }[] = [
    { id: "select", label: "Select", key: "V", icon: MousePointer2 },
    { id: "node", label: "Edit nodes", key: "N", icon: SplinePointer },
    { id: "rect", label: "Rectangle", key: "R", icon: Square },
    { id: "ellipse", label: "Ellipse", key: "E", icon: Circle },
    { id: "line", label: "Line", key: "L", icon: Slash },
    { id: "polygon", label: "Polygon / star", key: "Y", icon: Pentagon },
    { id: "pen", label: "Pen", key: "P", icon: PenTool },
    { id: "brush", label: "Brush", key: "B", icon: Brush },
    { id: "text", label: "Text", key: "T", icon: Type },
    { id: "eyedropper", label: "Eyedropper", key: "I", icon: Pipette },
    { id: "gradient", label: "Gradient", key: "G", icon: GradientIcon },
    { id: "warp", label: "Warp", key: "W", icon: WarpIcon },
    { id: "hand", label: "Hand", key: "H", icon: Hand },
  ];
</script>

<nav
  class="flex w-11 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-line bg-panel py-2"
  aria-label="Tools"
>
  {#each TOOL_BUTTONS as t (t.id)}
    <button
      class={["icon-btn shrink-0", app.toolId === t.id && "ui-on"]}
      title="{t.label} ({t.key})"
      aria-label={t.label}
      aria-pressed={app.toolId === t.id}
      onclick={() => setTool(t.id)}
    >
      <t.icon size={18} />
    </button>
  {/each}
</nav>

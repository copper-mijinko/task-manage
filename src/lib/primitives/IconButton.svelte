<script>
  import { ripple, tooltip } from "@lib/actions";
  /**
   * @typedef {Object} Props
   * @property {string} [activeColor]
   * @property {string} [normalColor]
   * @property {string} [rippleColor]
   * @property {string} [style]
   * @property {boolean} [disabled]
   * @property {boolean} [use_ripple]
   * @property {string} [variant] - "outlined", "text"
   * @property {any} [tooltipContent]
   * @property {any} [ariaLabel]
   * @property {any} [ariaPressed]
   * @property {string} [type]
   * @property {import('svelte').Snippet} [children]
   */

  /** @type {Props & { [key: string]: any }} */
  // カスタム要素としては使わないので、残りの属性（onclick 等）は rest でそのまま渡す。
  // svelte-ignore custom_element_props_identifier
  let {
    activeColor = "var(--theme-color-Info-dark)",
    normalColor = "var(--theme-color-Info-main)",
    rippleColor = "var(--theme-color-Sub-main)",
    style = "",
    disabled = false,
    use_ripple = true,
    variant = "filled",
    tooltipContent = undefined,
    ariaLabel = undefined,
    ariaPressed = undefined,
    type = "button",
    children,
    ...rest
  } = $props();
  // tooltip — keep reactive so a parent toggling tooltipContent (e.g. the
  // sidebar hamburger flipping its label between "open" and "close") is
  // picked up by the tooltip action's `update()` lifecycle.
  let use_tooltip = $derived(tooltipContent !== undefined);

  // 変種と無効状態から決まる色。
  let { afcolor, abgcolor, abdcolor, fcolor, bgcolor, bdcolor, shadow } = $derived.by(() => {
    let afcolor, abgcolor, abdcolor, fcolor, bgcolor, bdcolor, shadow;
    // Defaults for "filled" variant (used when no variant set)
    afcolor = "var(--theme-color-Main-light)";
    abgcolor = activeColor;
    abdcolor = "none";
    fcolor = "var(--theme-color-Main-light)";
    bgcolor = normalColor;
    bdcolor = "none";
    shadow = "0 0.15rem 0.375rem rgba(0,0,0,0.25), 0 .1em 0.1875rem rgba(0,0,0,0);";

    switch (variant) {
      case "outlined":
        afcolor = activeColor;
        abgcolor = "var(--theme-color-Shadow-sub)";
        abdcolor = activeColor;
        fcolor = normalColor;
        bgcolor = "transparent";
        bdcolor = normalColor;
        shadow = "none";
        break;
      case "text":
        afcolor = activeColor;
        abgcolor = "var(--theme-color-Shadow-sub)";
        abdcolor = "none";
        fcolor = normalColor;
        bgcolor = "transparent";
        bdcolor = "none";
        shadow = "none";
        break;
    }

    // Apply disabled overlay: keep variant shape but visually mute via opacity.
    // (color-only changes here ensure text/outlined variants don't become a solid gray block.)
    if (disabled) {
      shadow = "none";
    }
    return { afcolor, abgcolor, abdcolor, fcolor, bgcolor, bdcolor, shadow };
  });
</script>

<button
  {...rest}
  class="IconButton"
  {type}
  {disabled}
  aria-label={ariaLabel}
  aria-pressed={ariaPressed}
  use:ripple={{
    duration: 350,
    color: disabled ? "var(--theme-color-Sub-dark)" : rippleColor,
    disable: !use_ripple,
  }}
  use:tooltip={{
    color: "var(--theme-color-Main-main)",
    backgroundColor: "var(--theme-color-Sub-main)",
    wrapped: false,
    disable: !use_tooltip,
    content: tooltipContent,
    force: true,
  }}
  style="--shadow:{shadow}; --activeFontColor: {afcolor}; --activeBorderColor: {abdcolor}; --activeBackgroundColor: {abgcolor}; --backgroundColor: {bgcolor}; --borderColor: {bdcolor}; --fontColor: {fcolor}; {style}"
>
  {@render children?.()}
</button>

<style>
  button {
    display: flex;
    justify-content: center;
    align-items: center;
    height: var(--icon-button-size, 1.5rem);
    width: var(--icon-button-size, 1.5rem);
    padding: var(--icon-button-padding, 2px);
    border-radius: var(--icon-button-radius, var(--shape-sm));
    border: 1px solid var(--borderColor);
    margin: var(--button-margin, 0);
    cursor: pointer;
    background-color: var(--backgroundColor);
    color: var(--fontColor);
    flex-shrink: 0;
    box-sizing: border-box;
    transition:
      background-color 0.12s ease,
      border-color 0.12s ease,
      color 0.12s ease,
      box-shadow 0.12s ease;
  }
  button:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: var(--focus-ring-offset);
    z-index: 999;
    border: 1px solid var(--activeBorderColor);
    background-color: var(--activeBackgroundColor);
    color: var(--activeFontColor);
    box-shadow: var(--shadow);
  }
  button:hover,
  button:active {
    border: 1px solid var(--activeBorderColor);
    background-color: var(--activeBackgroundColor);
    color: var(--activeFontColor);
    box-shadow: var(--shadow);
  }
  /* オン・オフの切り替え（aria-pressed）は、オンのときに面を塗る。色の違いだけだと、
     色の見分けにくい人やダークテーマで、オンかどうかが分かりにくい。 */
  button[aria-pressed="true"]:not(:disabled) {
    background-color: color-mix(in srgb, var(--fontColor) 16%, transparent);
  }
  button:disabled {
    cursor: not-allowed;
    opacity: 0.38;
  }
  button:disabled:hover {
    background-color: var(--backgroundColor);
    border-color: var(--borderColor);
    color: var(--fontColor);
    box-shadow: var(--shadow);
  }
  .IconButton :global(svg) {
    width: 100%;
    height: 100%;
  }
</style>

/* The form agent's field scan, run in the page: marks the fields a person can see, with what each holds, and names every hidden one (honeypot). */
() => {
  const SKIP_TYPES = new Set(["hidden", "submit", "button", "image", "reset"]);
  // Names and labels of trap fields that plugins hide with CSS: a field that says it is one is never filled.
  const TRAP = /honey|hpot|\bhp[-_]|bot[-_]?(field|check|trap)|no[-_]?spam|anti[-_]?spam|leave (this |it )?(field )?(blank|empty)|(do not|don't) (fill|enter|complete)|if you are (a )?human|left unchanged|validation purposes/i;
  const MIN_PX = 4;
  const first = (window.__crmFirstValues ??= new Map());
  window.__crmNextMark ??= 1;

  const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
  const describe = (node) =>
    node instanceof Element ? `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""}${node.classList[0] ? `.${node.classList[0]}` : ""}` : "nothing";

  function labelOf(el) {
    const labelled = clean(el.getAttribute("aria-labelledby"))
      .split(" ")
      .map((id) => clean(document.getElementById(id)?.innerText))
      .join(" ");
    const options = [
      ...[...(el.labels ?? [])].map((label) => clean(label.innerText)),
      labelled,
      clean(el.getAttribute("aria-label")),
      clean(el.getAttribute("placeholder")),
      clean(el.getAttribute("title")),
    ];
    return (options.find((option) => option !== "") ?? "").slice(0, 120);
  }

  function trapText(el) {
    const words = [el.name, el.id, el.className, labelOf(el), el.parentElement?.className, el.closest("label, p, div")?.className];
    const match = words.map(clean).join(" ").match(TRAP);
    return match ? match[0] : "";
  }

  // Why a person cannot see this element, or "" when they can.
  function hiddenWhy(el) {
    if (el.closest("[hidden], [inert], [aria-hidden='true']")) return "hidden by the page markup";
    const shown = el.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true });
    if (!shown) return "not shown (display, visibility or opacity)";
    const before = el.getBoundingClientRect();
    if (before.width < MIN_PX || before.height < MIN_PX) {
      return `too small to see (${Math.round(before.width)}x${Math.round(before.height)} px)`;
    }
    // Measured before scrolling: a trap parked far to the side must not be scrolled into view and then pass.
    if (before.right + window.scrollX <= 0 || before.bottom + window.scrollY <= 0 || before.left >= document.documentElement.clientWidth) {
      return "placed off the page";
    }
    // Scrolled into view first, so a field lower down in a scrolling popup is measured where a person would see it.
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const box = el.getBoundingClientRect();
    let left = box.left;
    let top = box.top;
    let right = box.right;
    let bottom = box.bottom;
    for (let node = el; node instanceof Element && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (/inset\(\s*(4[5-9]|50|100)%|circle\(\s*0/.test(style.clipPath)) return `clipped away by ${describe(node)}`;
      // `clip` is deprecated but still applied, and the classic visually-hidden trap is built on it.
      const clip = style.clip.match(/rect\(([-\d.]+)px,?\s*([-\d.]+)px,?\s*([-\d.]+)px,?\s*([-\d.]+)px\)/);
      if (clip && (Number(clip[2]) - Number(clip[4]) < MIN_PX || Number(clip[3]) - Number(clip[1]) < MIN_PX)) {
        return `clipped away by ${describe(node)}`;
      }
      if (node === el) continue;
      const outer = node.getBoundingClientRect();
      // A container that hides its overflow cuts the field off; one that scrolls only when it is too small to use.
      if (/hidden|clip/.test(style.overflowX)) {
        left = Math.max(left, outer.left);
        right = Math.min(right, outer.right);
      }
      if (/hidden|clip/.test(style.overflowY)) {
        top = Math.max(top, outer.top);
        bottom = Math.min(bottom, outer.bottom);
      }
      const tooSmall =
        (/auto|scroll/.test(style.overflowX) && outer.width < MIN_PX) || (/auto|scroll/.test(style.overflowY) && outer.height < MIN_PX);
      if (tooSmall || right - left < MIN_PX || bottom - top < MIN_PX) return `cut off by ${describe(node)}`;
    }
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    if (hit === null) return "outside the screen";
    const reached = hit === el || el.contains(hit) || hit.closest("label")?.control === el;
    return reached ? "" : `covered by ${describe(hit)}`;
  }

  const valueOf = (el) => (el.type === "checkbox" || el.type === "radio" ? (el.checked ? "checked" : "") : el.value);
  // What a person sees in the field now: the agent reports these in its answer, not what it meant to type.
  function shownValue(el) {
    if (el.type === "checkbox" || el.type === "radio") return el.checked ? "ticked" : "not ticked";
    if (el.tagName === "SELECT") return clean(el.selectedOptions[0]?.text);
    return el.value;
  }
  const fields = [...document.querySelectorAll("input, textarea, select")].filter((el) => !SKIP_TYPES.has(el.type));

  return fields.map((el) => {
    el.dataset.crmField ??= `f${window.__crmNextMark++}`;
    const mark = el.dataset.crmField;
    if (!first.has(mark)) first.set(mark, valueOf(el));
    const kind = el.tagName === "SELECT" ? "select" : el.tagName === "TEXTAREA" ? "textarea" : el.type;
    const entry = {
      mark,
      kind,
      label: labelOf(el),
      name: clean(el.name).slice(0, 60),
      form: el.form ? [...document.forms].indexOf(el.form) + 1 : 0,
      required: el.required || el.getAttribute("aria-required") === "true",
      changed: first.get(mark) !== valueOf(el),
    };
    const trap = trapText(el);
    if (trap !== "") return { ...entry, visible: false, why: `named as a trap ("${trap}")`, use: "never touch" };
    const why = hiddenWhy(el);
    if (why === "") {
      const use = kind === "select" ? "select" : kind === "checkbox" || kind === "radio" ? "check" : "fill";
      return { ...entry, visible: true, use, selector: `[data-crm-field=${mark}]`, value: shownValue(el) };
    }
    // A styled checkbox hides its box and shows its label instead: a person clicks the label.
    const label = [...(el.labels ?? [])].find((candidate) => hiddenWhy(candidate) === "");
    if ((kind === "checkbox" || kind === "radio") && label !== undefined) {
      label.dataset.crmLabel = mark;
      return { ...entry, visible: true, use: "click the label", selector: `[data-crm-label=${mark}]`, value: shownValue(el) };
    }
    if (kind === "select") {
      return { ...entry, visible: false, why, use: "only through a dropdown you can see that asks the same question" };
    }
    return { ...entry, visible: false, why, use: "never touch" };
  });
}

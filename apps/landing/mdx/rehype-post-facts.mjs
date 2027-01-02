// A rehype plugin for the blog's posts. Each post gets two more exports: `contents`, its h2 and
// h3 headings for "On this page", and `words`, what the reading time is worked out from. It runs
// after rehype-slug, which gives the headings their ids. It's plain JavaScript because the MDX
// loader imports it by path: Turbopack can't be handed a function.

/** @param {unknown} value */
function expression(value) {
  if (Array.isArray(value)) {
    return { type: "ArrayExpression", elements: value.map(expression) };
  }
  if (value !== null && typeof value === "object") {
    return {
      type: "ObjectExpression",
      properties: Object.entries(value).map(([key, item]) => ({
        type: "Property",
        kind: "init",
        method: false,
        shorthand: false,
        computed: false,
        key: { type: "Identifier", name: key },
        value: expression(item),
      })),
    };
  }
  return { type: "Literal", value };
}

/** `export const <name> = <value>;` as the ES node MDX keeps in its tree. */
function exportConst(name, value) {
  return {
    type: "mdxjsEsm",
    value: "",
    data: {
      estree: {
        type: "Program",
        sourceType: "module",
        body: [
          {
            type: "ExportNamedDeclaration",
            specifiers: [],
            source: null,
            attributes: [],
            declaration: {
              type: "VariableDeclaration",
              kind: "const",
              declarations: [
                {
                  type: "VariableDeclarator",
                  id: { type: "Identifier", name },
                  init: expression(value),
                },
              ],
            },
          },
        ],
      },
    },
  };
}

/** @param {any} node */
function textOf(node) {
  if (node.type === "text") return node.value;
  return (node.children ?? []).map(textOf).join("");
}

export default function rehypePostFacts() {
  /** @param {any} tree */
  return (tree) => {
    /** @type {{ id: string; title: string; depth?: number }[]} */
    const contents = [];
    let words = 0;

    /** Code blocks aren't read word by word, so they don't count towards the reading time. */
    const visit = (/** @type {any} */ node, /** @type {boolean} */ inCode) => {
      if (node.type === "element" && (node.tagName === "h2" || node.tagName === "h3")) {
        const id = node.properties?.id;
        if (typeof id === "string") {
          const title = textOf(node).trim();
          contents.push(node.tagName === "h2" ? { id, title } : { id, title, depth: 2 });
        }
      }
      if (node.type === "text" && !inCode) {
        words += node.value.split(/\s+/).filter(Boolean).length;
      }
      const code = inCode || (node.type === "element" && node.tagName === "pre");
      for (const child of node.children ?? []) visit(child, code);
    };
    visit(tree, false);

    tree.children.unshift(exportConst("contents", contents), exportConst("words", words));
  };
}

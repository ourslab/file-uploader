// Slack message formatting (mrkdwn): code blocks, inline code, quotes, bullet and
// numbered lists, *bold*, _italic_, ~strike~, links and mentions.
// The server puts the plain text into .message-text[data-mrkdwn]; it is formatted here.
function escape_html(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function format_mrkdwn(text) {
  // Pieces already turned into HTML are held aside, so the later steps do not touch
  // them (no bold inside code, no italics inside URLs).
  let slots = [];
  let hold = html => "\u0001" + (slots.push(html) - 1) + "\u0001";
  let link = (url, label) => hold(`<a href="${escape_html(url)}" target="_blank" rel="noopener noreferrer">${escape_html(label)}</a>`);

  text = text.replace(/\r\n?/g, "\n");
  text = text.replace(/```\n?([\s\S]*?)\n?```/g, (m, code) => hold(`<pre class="code-block">${escape_html(code)}</pre>`));
  text = text.replace(/`([^`\n]+)`/g, (m, code) => hold(`<code>${escape_html(code)}</code>`));
  text = text.replace(/<((?:https?|mailto):[^|>\s]+)(?:\|([^>]+))?>/g, (m, url, label) => link(url, label || url.replace(/^mailto:/, "")));
  text = text.replace(/<#[A-Z0-9]+\|([^>]*)>/g, (m, name) => hold(`<span class="mention">#${escape_html(name)}</span>`));
  text = text.replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, (m, who) => hold(`<span class="mention">@${who}</span>`));
  text = text.replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, (m, name) => hold(`<span class="mention">${escape_html(name || "@group")}</span>`));
  text = text.replace(/https?:\/\/[^\s<>\u0001]+[^\s<>\u0001.,;:!?)\]}'"、。]/g, url => link(url, url));
  text = escape_html(text);

  // Inline styles: the marks must hug the text (*bold*, not * bold *).
  let style = (mark, tag) => {
    let m = mark.replace(/[*~]/g, "\\$&");
    let re = new RegExp(`(^|[^A-Za-z0-9${m}])${m}(?=\\S)([^${m}\\n]*?\\S)${m}(?![A-Za-z0-9${m}])`, "g");
    text = text.replace(re, `$1<${tag}>$2</${tag}>`);
  };
  style("*", "strong");
  style("_", "em");
  style("~", "del");

  let html = render_blocks(text.split("\n"));
  for (let i = 0; i < 3 && html.includes("\u0001"); i++) {
    html = html.replace(/\u0001(\d+)\u0001/g, (m, n) => slots[n]);
  }
  // A code block is a block of its own; the line breaks around it are not needed.
  return html.replace(/\n*(<pre class="code-block">)/g, "$1").replace(/(<\/pre>)\n*/g, "$1");
}
// Lines (already escaped) to blocks: quotes, lists and paragraphs.
const LIST_ITEM = /^([ \t]*)(?:([•◦▪▫‣·*-])|(\d+)[.)]) +(.*)$/;
function render_blocks(lines) {
  let out = "";
  let i = 0;
  while (i < lines.length) {
    if (/^&gt; ?/.test(lines[i])) {
      let quoted = [];
      while (i < lines.length && /^&gt; ?/.test(lines[i])) {
        quoted.push(lines[i].replace(/^&gt; ?/, ""));
        i++;
      }
      out += `<blockquote>${render_blocks(quoted)}</blockquote>`;
    } else if (LIST_ITEM.test(lines[i])) {
      let items = [];
      while (i < lines.length && LIST_ITEM.test(lines[i])) {
        let m = lines[i].match(LIST_ITEM);
        items.push({ indent: m[1].replace(/\t/g, "    ").length, ordered: m[3] !== undefined, number: m[3], content: m[4] });
        i++;
      }
      out += render_list(items);
    } else {
      let para = [];
      while (i < lines.length && !/^&gt; ?/.test(lines[i]) && !LIST_ITEM.test(lines[i])) {
        para.push(lines[i]);
        i++;
      }
      // Blank lines at the edges only add space around quotes and lists.
      while (para.length && para[0].trim() === "") para.shift();
      while (para.length && para[para.length - 1].trim() === "") para.pop();
      if (para.length) {
        out += `<div class="para">${para.join("\n")}</div>`;
      }
    }
  }
  return out;
}
// Nested lists from the indentation of the items (Slack exports "    ◦ sub item").
function render_list(items) {
  let html = "";
  let stack = [];
  for (let item of items) {
    while (stack.length > 1 && item.indent < stack[stack.length - 1].indent) {
      html += `</li></${stack.pop().tag}>`;
    }
    let top = stack[stack.length - 1];
    if (!top || item.indent > top.indent) {
      let tag = item.ordered ? "ol" : "ul";
      html += item.ordered ? `<ol start="${parseInt(item.number, 10)}">` : "<ul>";
      stack.push({ indent: item.indent, tag });
    } else {
      html += "</li>";
    }
    html += `<li>${item.content}`;
  }
  while (stack.length) {
    html += `</li></${stack.pop().tag}>`;
  }
  return html;
}
function format_messages(root) {
  root.querySelectorAll(".message-text[data-mrkdwn]").forEach(el => {
    el.innerHTML = format_mrkdwn(el.textContent);
    el.removeAttribute("data-mrkdwn");
    el.classList.add("is-formatted");
  });
}

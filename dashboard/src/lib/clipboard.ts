export async function copyText(text: string): Promise<void> {
  // navigator.clipboard only exists in secure contexts; a LAN dashboard over plain HTTP is not one.
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.appendChild(field);
  field.select();
  try {
    if (!document.execCommand("copy")) throw new Error("Copy to clipboard failed");
  } finally {
    field.remove();
  }
}

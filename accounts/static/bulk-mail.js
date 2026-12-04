"use strict";

window.bulkMail = (() => {
  const base = "/admin/bulk-mail";
  const form = $("bulk-mail-form");
  const selected = new Map();
  const list = $("bulk-mail-recipients");
  const mode = $("bulk-mail-audience");
  let cursor = null;
  let query = "";
  let total = 0;
  let verifiedTotal = 0;
  let requestId;
  let requestVersion = 0;

  function updateSelection() {
    $("bulk-mail-manual").hidden = mode.value !== "users";
    $("bulk-mail-selected").textContent =
      mode.value === "all"
        ? `全部有邮箱的账号（当前 ${total} 人）`
        : mode.value === "verified"
          ? `仅邮箱已验证的账号（当前 ${verifiedTotal} 人）`
          : `已选 ${selected.size} 人`;
  }
  async function recipients(reset) {
    const version = ++requestVersion;
    const params = new URLSearchParams({ q: query, after: reset ? 0 : cursor });
    const data = await api(base + "/recipients?" + params);
    if (version !== requestVersion) return;
    if (reset) list.replaceChildren();
    total = data.total;
    verifiedTotal = data.verified_total;
    cursor = data.next;
    for (const row of data.items) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = selected.has(row.id);
      box.addEventListener("change", () => {
        if (box.checked) {
          if (selected.size >= 1000) {
            box.checked = false;
            $("bulk-mail-status").textContent = "最多手动选择 1000 人。";
            return;
          }
          selected.set(row.id, row);
        } else selected.delete(row.id);
        updateSelection();
      });
      label.append(
        box,
        ` ${row.display_name} · ${row.email} · ${row.verified ? "已验证" : "未验证"}${row.enabled ? "" : " · 已停用"}`,
      );
      list.append(label);
    }
    if (reset && !data.items.length) list.textContent = "没有符合条件的账号。";
    $("bulk-mail-more").hidden = cursor === null;
    updateSelection();
  }

  async function history() {
    const data = await api(base);
    $("bulk-mail-submit").disabled = !data.configured;
    if (!data.configured)
      $("bulk-mail-status").textContent = "发信服务尚未配置。";
    const output = $("bulk-mail-history");
    output.replaceChildren();
    for (const row of data.items) {
      const item = document.createElement("li");
      item.textContent = `${row.subject} · ${new Date(row.created * 1000).toLocaleString()} · 共 ${row.total} 人，待处理 ${row.pending}，邮件服务器已接收 ${row.accepted}，失败 ${row.failed}，结果未知 ${row.unknown}，跳过 ${row.skipped}`;
      output.append(item);
    }
    if (!data.items.length) output.textContent = "暂无发送记录。";
  }

  mode.addEventListener("change", updateSelection);
  $("bulk-mail-search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    query = $("bulk-mail-search").value.trim();
    return run(() => recipients(true))();
  });
  $("bulk-mail-more").addEventListener(
    "click",
    run(() => recipients(false)),
  );
  $("bulk-mail-refresh").addEventListener("click", run(history));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    return run(async () => {
      const ids = mode.value === "users" ? [...selected.keys()] : [];
      const count =
        mode.value === "all"
          ? total
          : mode.value === "verified"
            ? verifiedTotal
            : ids.length;
      if (!count) {
        $("bulk-mail-status").textContent = "请选择收件人。";
        return;
      }
      if (!window.confirm(`确认将邮件加入发送队列？当前选择 ${count} 人。`))
        return;
      const button = $("bulk-mail-submit");
      if (button.disabled) return;
      button.disabled = true;
      $("bulk-mail-status").textContent = "正在加入发送队列…";
      requestId ??= crypto.randomUUID();
      try {
        const result = await api(base, "POST", {
          id: requestId,
          subject: form.elements.subject.value,
          body: form.elements.body.value,
          audience: mode.value,
          user_ids: ids,
        });
        requestId = undefined;
        selected.clear();
        form.reset();
        updateSelection();
        $("bulk-mail-status").textContent =
          result.total === undefined
            ? "邮件任务已存在，请查看发送记录。"
            : `已加入发送队列，共 ${result.total} 人。`;
        await Promise.all([recipients(true), history()]);
      } finally {
        button.disabled = false;
      }
    })();
  });
  return {
    async load() {
      await Promise.all([recipients(true), history()]);
      updateSelection();
    },
  };
})();

import { useState } from "react";
import { matchPath, useLocation } from "react-router-dom";
import { Loader2, LockKeyhole } from "lucide-react";
import api from "../api/api";
import { useAuth } from "../context/AuthContext";
import { useI18n } from "../context/I18nContext";
import { SidebarPageVisibility, useSystemSettings } from "../context/SystemSettingsContext";
import { Button, Field, TextInput } from "../pages/assetDelivery/shared";
import { ANALYTICS_SECTIONS } from "../pages/analytics/analyticsUtils";

function hiddenPageId(hidden, pathname) {
  let path = pathname;
  try {
    path = decodeURI(path);
  } catch {
    // Use the raw path when the router receives a malformed escape.
  }
  path = path.toLowerCase().replace(/\/+$/, "") || "/home";
  if (path === "/analytic" && ANALYTICS_SECTIONS.every(({ path: section }) => hidden.includes(`/analytic/${section}`))) {
    return "/analytic/overview";
  }
  if (matchPath("/analytic/channels/:channelId", path)) {
    if (hidden.includes("/analytic/channels#detail")) return "/analytic/channels#detail";
    path = "/analytic/channels";
  }
  return hidden.includes(path) ? path : null;
}

function AccessPanel({ children }) {
  return (
    <div className="page-stage p-4 lg:p-8">
      <section className="surface-3d max-w-md space-y-4 rounded-3xl border border-slate-200 bg-white p-6">
        {children}
      </section>
    </div>
  );
}

function HiddenPage({ id, children }) {
  const { isAdmin } = useAuth();
  const { t, tm, tk } = useI18n();
  const [visibleContent, setVisibleContent] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function unlock(event) {
    event.preventDefault();
    if (saving) return;
    const input = event.currentTarget.elements.namedItem("hidden-page-code");
    const code = input.value;
    input.value = "";
    setSaving(true);
    setError("");
    try {
      const { data } = await api.post("/settings/sidebar/unlock-page", { id, code });
      setVisibleContent(data.visibleContent);
    } catch (err) {
      setError(err.response?.data?.message || tk("Could not unlock this page."));
    } finally {
      setSaving(false);
    }
  }

  if (isAdmin && visibleContent) {
    return <SidebarPageVisibility id={id} visibleContent={visibleContent}>{children}</SidebarPageVisibility>;
  }

  return (
    <AccessPanel>
      <h1 className="text-xl font-black">{t("This page is hidden")}</h1>
      {isAdmin ? (
        <form className="space-y-4" onSubmit={unlock}>
          <Field label={t("Sidebar confirmation code")} htmlFor="hidden-page-code">
            <TextInput id="hidden-page-code" type="password" autoComplete="off" required readOnly={saving} />
          </Field>
          {error && <p role="alert" className="text-sm font-semibold text-red-600">{tm(error)}</p>}
          <Button type="submit" icon={LockKeyhole} loading={saving}>{t("Unlock page")}</Button>
        </form>
      ) : <p className="text-sm text-slate-600">{t("Only administrators can unlock this page.")}</p>}
    </AccessPanel>
  );
}

export default function SidebarPageAccess({ children }) {
  const { pathname } = useLocation();
  const { token } = useAuth();
  const { sidebar, loading, refreshSettings } = useSystemSettings();
  const { t } = useI18n();
  if (!sidebar && loading) {
    return <div className="flex justify-center p-12" role="status"><Loader2 className="animate-spin text-blue-600" size={36} /></div>;
  }
  if (!sidebar) {
    return (
      <AccessPanel>
        <p role="alert">{t("Could not load the sidebar menu.")}</p>
        <Button onClick={refreshSettings}>{t("Reload menu")}</Button>
      </AccessPanel>
    );
  }
  const id = hiddenPageId(sidebar.hidden, pathname);
  // The settings editor already asks administrators for the same code.
  if (id === "/settings/sidebar") return children;
  return id ? <HiddenPage key={JSON.stringify([token, id])} id={id}>{children}</HiddenPage> : children;
}

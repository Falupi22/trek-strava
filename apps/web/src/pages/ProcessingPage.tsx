import { useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { stravaApi } from "../api/strava";
import Layout from "../components/Layout";

import { useI18n } from "../i18n";

export default function ProcessingPage() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const MESSAGES = t.processing.messages;
  const [msgIdx, setMsgIdx] = useState(0);

  const { data, isPending } = useQuery({
    queryKey: ["strava-summary"],
    queryFn: stravaApi.getSummary,
    refetchInterval: 2000,
  });

  // True once this page has seen the sync still running. Only then is the
  // short pause before the dashboard worth it (the user watched it finish);
  // someone arriving after the sync is done goes straight on (see below).
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (data && !data.synced) setWaited(true);
  }, [data]);

  // Both redirects replace this page in the history, so Back from the
  // dashboard doesn't land here and bounce forward again. Timers are cleared
  // when the page closes, so they can't pull the user back after they've left.
  useEffect(() => {
    if (!data?.synced || !waited) return;
    const t = setTimeout(() => navigate("/dashboard", { replace: true }), 800);
    return () => clearTimeout(t);
  }, [data?.synced, waited]);

  // Safety net: if the sync fails (e.g. Strava rejects the token), don't
  // leave the user on a spinner forever. The dashboard keeps polling.
  useEffect(() => {
    const t = setTimeout(() => navigate("/dashboard", { replace: true }), 90_000);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const m = setInterval(
      () => setMsgIdx((p) => (p + 1) % MESSAGES.length),
      900,
    );
    return () => clearInterval(m);
  }, []);

  // Don't flash the animation before the first answer, and skip it entirely
  // when the sync had already finished (e.g. opening /processing directly).
  if (isPending) return null;
  if (data?.synced && !waited) return <Navigate to="/dashboard" replace />;

  return (
    <Layout narrow>
      <div className="center-screen">
        <div className="card fade-in" style={{ width: "100%" }}>
          <div className="spinner" />
          <h1 className="section-title" style={{ fontSize: 22 }}>
            {t.processing.title}
          </h1>
          <p className="page-subtitle" role="status">
            {MESSAGES[msgIdx]}
          </p>
          <div className="progress">
            <div />
          </div>
        </div>
      </div>
    </Layout>
  );
}

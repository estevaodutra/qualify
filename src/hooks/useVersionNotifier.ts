import { useState, useEffect, useCallback, useRef } from "react";

export interface VersionUpdateInfo {
  commit: string;
  shortCommit: string;
  message: string;
  author?: string;
  date?: string;
  source: "server" | "dev";
}

const POLL_INTERVAL_MS = 35 * 1000; // 35 seconds
const MIN_RECHECK_INTERVAL_MS = 15 * 1000; // 15 seconds debounce on focus

export function useVersionNotifier(initialBaseline?: string) {
  // Current loaded commit at the time of app build or initial load
  const initialAppCommit =
    initialBaseline ||
    (typeof __APP_COMMIT_HASH__ !== "undefined" && __APP_COMMIT_HASH__
      ? __APP_COMMIT_HASH__.trim()
      : null);

  const [currentCommit, setCurrentCommit] = useState<string | null>(initialAppCommit);
  const [updateInfo, setUpdateInfo] = useState<VersionUpdateInfo | null>(null);
  const [hasUpdate, setHasUpdate] = useState(false);
  const [isChecking, setIsChecking] = useState(false);

  const lastCheckedAtRef = useRef<number>(0);
  const currentCommitRef = useRef<string | null>(initialAppCommit);

  useEffect(() => {
    currentCommitRef.current = currentCommit;
  }, [currentCommit]);

  const checkForUpdate = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && now - lastCheckedAtRef.current < MIN_RECHECK_INTERVAL_MS && lastCheckedAtRef.current > 0) {
      return;
    }
    lastCheckedAtRef.current = now;
    setIsChecking(true);

    try {
      const source = import.meta.env.DEV ? "dev" : "server";
      const endpoint = source === "dev" ? "/__git_version" : "/version.json";
      const response = await fetch(endpoint, { cache: "no-store" });
      if (!response.ok) return;
      const version = await response.json();
      const remoteCommit = typeof version.commit === "string" ? version.commit.trim() : "";
      if (!remoteCommit) return;

      const activeBaseline = currentCommitRef.current;

      // If we didn't have an active baseline yet, set this as the baseline
      if (!activeBaseline) {
        setCurrentCommit(remoteCommit);
        currentCommitRef.current = remoteCommit;
        setIsChecking(false);
        return;
      }

      // Compare remote commit with active baseline
      if (remoteCommit === activeBaseline) {
        setHasUpdate(false);
        setUpdateInfo(null);
      } else {
        // Check if user already dismissed this specific commit in this session
        const dismissedSha = sessionStorage.getItem("dismissed_version_sha");
        if (dismissedSha === remoteCommit) {
          setHasUpdate(false);
          setUpdateInfo(null);
          setIsChecking(false);
          return;
        }

        setUpdateInfo({
          commit: remoteCommit,
          shortCommit: remoteCommit.substring(0, 7),
          message: version.message || "",
          date: version.builtAt || "",
          source,
        });
        setHasUpdate(true);
      }
    } catch (err) {
      console.warn("[VersionNotifier] Error checking for version updates:", err);
    } finally {
      setIsChecking(false);
    }
  }, []);

  // Dismiss notification for the current commit
  const dismiss = useCallback(() => {
    if (updateInfo?.commit) {
      sessionStorage.setItem("dismissed_version_sha", updateInfo.commit);
    }
    setHasUpdate(false);
  }, [updateInfo]);

  // Reload page cleanly to update
  const reloadPage = useCallback(() => {
    if (updateInfo?.commit) {
      sessionStorage.setItem("dismissed_version_sha", updateInfo.commit);
    }

    // Update service worker if registered
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .getRegistrations()
        .then((registrations) => {
          registrations.forEach((registration) => {
            registration.update();
          });
        })
        .catch(() => {});
    }

    // Small delay to allow any pending storage / sw actions, then force reload
    setTimeout(() => {
      window.location.reload();
    }, 150);
  }, [updateInfo]);

  // Initial check & interval polling
  useEffect(() => {
    // Initial check after 3 seconds
    const initialTimer = setTimeout(() => {
      checkForUpdate();
    }, 3000);

    // Periodic polling
    const intervalTimer = setInterval(() => {
      if (!document.hidden) {
        checkForUpdate();
      }
    }, POLL_INTERVAL_MS);

    // Instant check when user switches back to Qualify window (e.g. after git push in terminal)
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        checkForUpdate();
      }
    };

    const handleFocus = () => {
      checkForUpdate();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleFocus);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleFocus);
    };
  }, [checkForUpdate]);

  return {
    hasUpdate,
    updateInfo,
    isChecking,
    dismiss,
    reloadPage,
    checkForUpdate,
  };
}

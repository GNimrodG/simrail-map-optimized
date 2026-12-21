import { useLocalStorage } from "@mantine/hooks";
import { useState } from "react";

import { ERROR_REPORTING_PURPOSE, hasConsent } from "../utils/consent";
import { ALL_SETTINGS_KEYS } from "./useSetting";

const STORAGE_KEY = "settings-seen-keys";

export function useNewSettingsNotification() {
  const [seenKeys, setSeenKeys] = useLocalStorage<string[]>({
    key: STORAGE_KEY,
    defaultValue: [],
  });

  // dismissed for this visit even when the seen settings can't be stored (cookies not accepted)
  const [dismissed, setDismissed] = useState(false);

  // Check if there are any new settings the user hasn't seen
  const hasNewSettings = !dismissed && ALL_SETTINGS_KEYS.some((key) => !seenKeys.includes(key));

  const markAsSeen = () => {
    setDismissed(true);

    // Only store in localStorage if the visitor accepted the cookies (error reporting in the consent dialog)
    if (!hasConsent(ERROR_REPORTING_PURPOSE)) {
      return;
    }

    // Store all current settings keys as seen
    setSeenKeys([...ALL_SETTINGS_KEYS]);
  };

  return {
    hasNewSettings,
    markAsSeen,
  };
}

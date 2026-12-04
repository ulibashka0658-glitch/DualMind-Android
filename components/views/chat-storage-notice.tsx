import { useChat, useSystem } from "@/context";
import { translateUi, useUiLanguage } from "@/context/ui-language";
import { Text } from "react-native";

export default function ChatStorageNotice() {
  const { storageStatus } = useChat();
  const { colorScheme } = useSystem();
  const { language } = useUiLanguage();
  const message = storageStatus === "read-error"
    ? translateUi(language, "Не удалось загрузить историю. Изменения в этой сессии не сохраняются.", "Chat history could not be loaded. Changes in this session will not be saved.")
    : storageStatus === "write-error"
      ? translateUi(language, "Не удалось сохранить историю. Последние изменения могут потеряться.", "Chat history could not be saved. Recent changes may be lost.")
      : null;
  if (!message) return null;
  return <Text testID="chat-storage-notice" accessibilityRole="alert" accessibilityLiveRegion="polite"
    style={{ backgroundColor: colorScheme.errorContainer, color: colorScheme.onErrorContainer, padding: 8 }}>
    {message}
  </Text>;
}

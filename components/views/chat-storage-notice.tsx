import { useChat, useSystem } from "@/context";
import { translateUi, useUiLanguage } from "@/context/ui-language";
import { Pressable, Text, View } from "react-native";

export default function ChatStorageNotice() {
  const { storageStatus, retrySave } = useChat();
  const { colorScheme } = useSystem();
  const { language } = useUiLanguage();
  const message = storageStatus === "read-error"
    ? translateUi(language, "Не удалось загрузить историю. Изменения в этой сессии не сохраняются.", "Chat history could not be loaded. Changes in this session will not be saved.")
    : storageStatus === "write-error"
      ? translateUi(language, "Не удалось сохранить историю. Последние изменения могут потеряться.", "Chat history could not be saved. Recent changes may be lost.")
      : null;
  if (!message) return null;
  return (
    <View style={{ backgroundColor: colorScheme.errorContainer, padding: 8 }}>
      <Text testID="chat-storage-notice" accessibilityRole="alert" accessibilityLiveRegion="polite"
        style={{ color: colorScheme.onErrorContainer }}>
        {message}
      </Text>
      {storageStatus === "write-error" && (
        <Pressable accessibilityRole="button" onPress={retrySave} style={{ paddingVertical: 8 }}>
          <Text style={{ color: colorScheme.onErrorContainer, fontWeight: "bold" }}>
            {translateUi(language, "Повторить сохранение", "Retry saving")}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

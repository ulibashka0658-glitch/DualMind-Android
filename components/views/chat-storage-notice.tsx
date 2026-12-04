import { useChat, useSystem } from "@/context";
import { translateUi, useUiLanguage } from "@/context/ui-language";
import { Pressable, Text, View } from "react-native";

export default function ChatStorageNotice() {
  const { storageStatus, retrySave, retryLoad } = useChat();
  const { colorScheme } = useSystem();
  const { language } = useUiLanguage();
  const message = storageStatus === "read-error"
    ? translateUi(language, "Не удалось загрузить историю. Можно повторить загрузку.", "Chat history could not be loaded. You can try again.")
    : storageStatus === "read-retrying"
      ? translateUi(language, "Повторная загрузка истории…", "Loading chat history again…")
      : storageStatus === "read-error-edited"
        ? translateUi(language, "История не загружена. Скопируйте нужные изменения вручную перед перезапуском: они не сохранятся.", "History could not be loaded. Copy any changes you want to keep before restarting; they will not be saved.")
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
      {storageStatus === "read-error" && (
        <Pressable accessibilityRole="button" onPress={retryLoad} style={{ paddingVertical: 8 }}>
          <Text style={{ color: colorScheme.onErrorContainer, fontWeight: "bold" }}>
            {translateUi(language, "Повторить загрузку", "Retry loading")}
          </Text>
        </Pressable>
      )}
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

import Popover from "@/components/views/popover-view";
import { useChat, useLLM, useSystem } from "@/context";
import * as FileSystem from "expo-file-system/legacy";
import { deleteNode, getRootMapping, MessageNode, updateContent } from "message-nodes";
import { useEffect, useRef, useState } from "react";
import { Alert, LayoutRectangle, StyleSheet, Text, TextInput, TouchableOpacity } from "react-native";

function ChatButton({ node, testID }: { node: MessageNode<string>, testID?: string }) {
  const { root, setRoot, mappings, setMappings } = useChat();
  const { colorScheme } = useSystem();
  const { stopForChat } = useLLM();
  const [visible, setVisible] = useState<boolean>(false);
  const [rename, setRename] = useState<boolean>(false);
  const [renameEvent, setRenameEvent] = useState<string>("");
  const [anchor, setAnchor] = useState<LayoutRectangle | null>(null);
  const anchorRef = useRef<Text>(null);

  useEffect(() => {
    if (!rename) return;

    const timeout = setTimeout(() => setRename(false), 5000);

    return () => clearTimeout(timeout);
  }, [rename, renameEvent]);

  const open = () => {
    // The menu still works when Android cannot measure a recycled list row.
    setAnchor(null);
    setVisible(true);
    anchorRef.current?.measureInWindow?.((x, y, width, height) => {
      if (width > 0 && height > 0) setAnchor({ x, y, width, height });
    });
  };

  const renameChat = (title: string) => {
    setMappings((prev) => updateContent<string, Record<string, any>>(prev, node.id, c => c, m => ({ ...m, title })));
    setRename(false);
  };

  const exportChat = async () => {
    const rootMapping = getRootMapping<string>(mappings, node.id);

    const filename = `${node.metadata?.title || "New Chat"}.json`;

    const json = JSON.stringify(rootMapping, null, 2);

    const perms = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!perms.granted) return;

    const fileUri = await FileSystem.StorageAccessFramework.createFileAsync(
      perms.directoryUri,
      filename,
      "application/json"
    );

    await FileSystem.writeAsStringAsync(fileUri, json, {
      encoding: FileSystem.EncodingType.UTF8,
    });
  }

  const toggleArchive = () => {
    setVisible(false);
    if (root === node.id) setRoot(undefined);
    setMappings(prev => updateContent<string, Record<string, any>>(prev, node.id, c => c, m => ({ ...m, archived: !m?.archived })));
  };

  const deleteChat = () => {
    setVisible(false);
    Alert.alert("Удалить чат?", "Этот чат будет удалён без возможности восстановления.", [
      { text: "Отмена", style: "cancel" },
      { text: "Удалить", style: "destructive", onPress: () => {
        void stopForChat(node.id);
        if (root === node.id) setRoot(undefined);
        setMappings(prev => deleteNode(prev, node.id));
      } },
    ]);
  }

  const styles = StyleSheet.create({
    view: {
      flexDirection: "column"
    },
    button: {
      paddingVertical: 12,
      paddingHorizontal: 18,
      width: "100%",
    },
    buttonText: {
      color: colorScheme.onSurface,
      fontSize: 16,
    },
    buttonTextActive: {
      color: colorScheme.primary
    },
    popoverButton: {
      paddingVertical: 8,
      paddingHorizontal: 12,
      color: colorScheme.onSurface,
      fontSize: 16,
    },
  });
    
  return (
    <>
      {!rename && <TouchableOpacity
        testID={testID}
        key={`${node.id}-button`}
        style={styles.button}
        onPress={() => setRoot(node.id)}
        onLongPress={open}
      >
        <Text
          ref={anchorRef}
          style={[
            styles.buttonText,
            root === node.id ? styles.buttonTextActive : null
          ]}
          numberOfLines={1}
        >
          {node.metadata?.title || "New Chat"}
        </Text>
      </TouchableOpacity>}
      {rename && <TextInput
        testID={`${testID}-textfield`}
        key={`${node.id}-textfield`}
        style={[
          styles.button, 
          styles.buttonText, 
          root === node.id ? styles.buttonTextActive : null
        ]}
        defaultValue={node.metadata?.title || "New Chat"}
        onChange={(e) => setRenameEvent(e.nativeEvent.text)}
        onEndEditing={(e) => renameChat(e.nativeEvent.text)}
        autoFocus
      />}
      <Popover
        position="bottom"
        anchor={anchor}
        offset={{ y: (anchor?.height ?? 0) }}
        width={120}
        visible={visible}
        onClose={() => setVisible(false)}
      >
        <TouchableOpacity
          testID={`${testID}-rename`}
          onPress={() => {
            setVisible(false);
            setRename(true);
          }}
        >
          <Text style={styles.popoverButton}>Переименовать</Text>
        </TouchableOpacity>
        <TouchableOpacity
          testID={`${testID}-export`}
          onPress={exportChat}
        >
          <Text style={styles.popoverButton}>Экспортировать</Text>
        </TouchableOpacity>
        <TouchableOpacity
          testID={`${testID}-archive`}
          onPress={toggleArchive}
        >
          <Text style={styles.popoverButton}>{node.metadata?.archived ? "Восстановить" : "В архив"}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          testID={`${testID}-delete`}
          onPress={deleteChat}
        >
          <Text style={styles.popoverButton}>Удалить чат</Text>
        </TouchableOpacity>
      </Popover>
    </>
  );
}

export default ChatButton;
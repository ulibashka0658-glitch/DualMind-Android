import { Pressable, Text, type StyleProp, type TextStyle, type ViewStyle } from "react-native";

type LocalTextQaButtonProps = {
  label: string;
  disabled: boolean;
  onPress: () => void;
  buttonStyle?: StyleProp<ViewStyle>;
  labelStyle?: StyleProp<TextStyle>;
};

// Shared UI only. Its caller owns QA eligibility, the request and its lifetime.
export default function LocalTextQaButton({
  label, disabled, onPress, buttonStyle, labelStyle,
}: LocalTextQaButtonProps) {
  return (
    <Pressable
      testID="dualmind-local-text-check"
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={buttonStyle}
    >
      <Text style={labelStyle}>{label}</Text>
    </Pressable>
  );
}

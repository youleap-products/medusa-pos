import { clx } from '@/utils/clx';
import React, { useEffect, useState } from 'react';
import { TextInput, TouchableOpacity, View } from 'react-native';
import { Loader } from '../icons/loader';
import { Minus } from '../icons/minus';
import { Plus } from '../icons/plus';

interface QuantityPickerProps {
  quantity: number;
  onQuantityChange: (newQuantity: number) => void;
  min?: number;
  max?: number;
  disabled?: boolean;
  isPending?: boolean;
  variant?: 'default' | 'ghost';
  className?: string;
  touch?: boolean;
  locale?: 'en' | 'he';
}

export function QuantityPicker({
  quantity,
  onQuantityChange,
  min = 1,
  max = Infinity,
  disabled = false,
  isPending = false,
  variant = 'default',
  className = '',
  touch = false,
  locale = 'en',
}: QuantityPickerProps) {
  const [inputValue, setInputValue] = useState(quantity.toString());

  useEffect(() => {
    setInputValue(quantity.toString());
  }, [quantity]);

  const handleDecrement = () => {
    if (quantity > min && !disabled) {
      onQuantityChange(quantity - 1);
    }
  };

  const handleIncrement = () => {
    if (quantity < max && !disabled) {
      onQuantityChange(quantity + 1);
    }
  };

  const handleInputChange = (text: string) => {
    if (disabled) return;

    setInputValue(text);

    if (text === '') {
      return;
    }

    const numValue = parseInt(text, 10);

    if (!isNaN(numValue) && numValue >= min && numValue <= max) {
      onQuantityChange(numValue);
    }
  };

  const handleInputBlur = () => {
    if (inputValue === '' || isNaN(parseInt(inputValue, 10))) {
      setInputValue(min.toString());
      onQuantityChange(min);
    } else {
      const numValue = parseInt(inputValue, 10);
      if (numValue < min) {
        setInputValue(min.toString());
        onQuantityChange(min);
      } else if (numValue > max) {
        setInputValue(max.toString());
        onQuantityChange(max);
      }
    }
  };

  const canDecrement = quantity > min && !disabled && !isPending;
  const canIncrement = quantity < max && !disabled && !isPending;

  return (
    <View className="flex-row items-center gap-2">
      <View
        className={clx(
          'flex-row overflow-hidden rounded-md',
          variant === 'default' ? 'h-8 border border-gray-200' : 'h-10',
          touch && 'h-12 rounded-xl border border-pos-border bg-white',
          className,
        )}
      >
        <TouchableOpacity
          className={clx("w-8 items-center justify-center", touch && "w-12")}
          accessibilityRole="button"
          accessibilityLabel={locale === 'he' ? 'הפחתת כמות' : 'Decrease quantity'}
          onPress={handleDecrement}
          disabled={!canDecrement}
        >
          <Minus
            size={variant === 'default' ? 16 : 24}
            className={clx({
              'text-gray-400': variant === 'default',
              'text-gray-300': !canDecrement,
            })}
          />
        </TouchableOpacity>
        <View
          className={clx(
            'items-center justify-center',
            variant === 'default' ? 'w-8 border-x border-gray-200' : 'w-12',
            touch && 'w-12 border-pos-border',
          )}
        >
          <TextInput
            accessibilityLabel={locale === 'he' ? 'כמות' : 'Quantity'}
            value={inputValue}
            onChangeText={handleInputChange}
            onBlur={handleInputBlur}
            keyboardType="numeric"
            textAlign="center"
            verticalAlign="middle"
            className={clx(
              'h-full w-full !p-0',
              variant === 'default' ? '' : 'text-[1.5rem]',
              disabled ? 'text-gray-300' : '',
            )}
            editable={!disabled}
            selectTextOnFocus
          />
        </View>
        <TouchableOpacity
          className={clx("w-8 items-center justify-center", touch && "w-12")}
          accessibilityRole="button"
          accessibilityLabel={locale === 'he' ? 'הגדלת כמות' : 'Increase quantity'}
          onPress={handleIncrement}
          disabled={!canIncrement}
          testID="quantity-increment"
        >
          <Plus
            size={variant === 'default' ? 16 : 24}
            className={clx(variant === 'default' ? 'text-gray-400' : '', !canIncrement ? 'text-gray-300' : '')}
          />
        </TouchableOpacity>
      </View>
      {isPending && <Loader size={16} color="#B5B5B5" className="animate-spin" />}
    </View>
  );
}

export default QuantityPicker;

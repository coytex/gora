import React from 'react';
import {PixelRatio, StyleSheet, Text, View} from 'react-native';
import {useMenu} from '../../../components/Manage';
import {palette} from '../../../theme';
import {EnterRow, HairRow, type IconName} from '../../../ui';
import {kindOf, txAmountText, txGroups, txLine, txTitle, type Tx} from '../../../gora/finance-ui';

const ICON: Record<string, IconName> = {expense: 'arrow-up-right', income: 'arrow-down', transfer: 'refresh'};

/**
 * Operations by day (D18 «Операции», D19): a day title, then hairline rows: category or note, the account, the amount with its sign in ink on the
 * right (under the title at a large font or 320 dp). A tap changes, the long press has «Изменить» and «Удалить», both also as accessibility actions.
 */
export function TxRows({list, currencyOf, whereOf, scope, onOpen, onDelete, writable}: {list: readonly Tx[]; currencyOf: (tx: Tx) => string; whereOf: (tx: Tx) => string | null; scope: string; onOpen: (tx: Tx) => void; onDelete: (tx: Tx) => void; writable: boolean}) {
  const stacked = PixelRatio.getFontScale() >= 1.3, menu = useMenu();
  return <>{menu.sheet}{txGroups(list).map(group => <View key={group.key}>
    <Text accessibilityRole="header" style={s.day}>{group.title}</Text>
    {group.items.map((tx, index) => {
      const amount = txAmountText(tx, currencyOf(tx)), line = txLine(tx, whereOf(tx)), title = txTitle(tx);
      return <EnterRow key={tx.id} index={index} scope={scope} itemKey={tx.id}>
        <HairRow first={index === 0} icon={ICON[kindOf(tx.type)]} title={title} lines={2} line={stacked ? [line, amount].filter(Boolean).join('\n') : line || undefined} lineLines={3} value={stacked ? undefined : amount}
          label={`${title}. ${amount}${line ? `. ${line}` : ''}`} actions={writable ? [{name: 'edit', label: 'Изменить'}, {name: 'delete', label: 'Удалить'}] : undefined} onAction={name => name === 'edit' ? onOpen(tx) : onDelete(tx)}
          onPress={writable ? () => onOpen(tx) : undefined} onLongPress={writable ? () => menu.open(title, [{label: 'Изменить', icon: 'edit', onPress: () => onOpen(tx)}, {label: 'Удалить', icon: 'trash', danger: true, onPress: () => onDelete(tx)}]) : undefined}/>
      </EnterRow>;
    })}
  </View>)}</>;
}
const s = StyleSheet.create({day: {fontSize: 13, color: palette.muted, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 2}});

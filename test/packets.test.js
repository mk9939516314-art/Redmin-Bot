// Validates every packet the bot sends against the official 1.26.60 protocol schema.
const { createSerializer, createDeserializer } = require('bedrock-protocol/src/transforms/serializer')
const V = process.env.MC_VERSION || '1.26.60'
const s = createSerializer(V); const d = createDeserializer(V)
const item = { network_id: 5, count: 10, metadata: 0, has_stack_id: true, stack_id: 7, block_runtime_id: 123, extra: { has_nbt: false, can_place_on: [], can_destroy: [] } }
const packets = {
  player_auth_input: { pitch: 0, yaw: 90, position: { x: 1, y: 70.62, z: 1 }, move_vector: { x: 0, z: 1 }, head_yaw: 90, input_data: ['up', 'jumping', 'block_action'], input_mode: 'mouse', play_mode: 'normal', interaction_model: 'crosshair', interact_rotation: { x: 0, z: 90 }, tick: 100n, delta: { x: 0.2, y: 0, z: 0 }, transaction: undefined, item_stack_request: undefined, block_action: [{ action: 'start_break', position: { x: 1, y: 2, z: 3 }, face: 1 }], vehicle_rotation: undefined, predicted_vehicle: undefined, analogue_move_vector: { x: 0, z: 1 }, camera_orientation: { x: 0, y: 0, z: 1 }, raw_move_vector: { x: 0, z: 1 } },
  inventory_transaction: { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [], transaction_data: { action_type: 'click_block', trigger_type: 'player_input', block_position: { x: 1, y: 64, z: 1 }, face: 1, hotbar_slot: 0, hand: 'main_hand', held_item: item, player_pos: { x: 1, y: 66, z: 1 }, click_pos: { x: 0.5, y: 1, z: 0.5 }, block_runtime_id: 12, client_prediction: 'success', client_cooldown_state: 'off' } } },
  mob_equipment: { runtime_entity_id: 5n, item, slot: 0, selected_slot: 0, window_id: 'inventory' },
  mob_equipment_air: ['mob_equipment', { runtime_entity_id: 5n, item: { network_id: 0 }, slot: 1, selected_slot: 1, window_id: 'inventory' }],
  item_stack_request: { requests: [{ request_id: -3, actions: [{ type_id: 'swap', legacy_type_id: 0, source: { slot_type: { container_id: 'inventory' }, slot: 12, stack_id: 7 }, destination: { slot_type: { container_id: 'hotbar' }, slot: 1, stack_id: 0 } }], custom_names: [], cause: -1 }] },
  item_stack_request_drop: ['item_stack_request', { requests: [{ request_id: -5, actions: [{ type_id: 'drop', legacy_type_id: 0, count: 3, source: { slot_type: { container_id: 'hotbar' }, slot: 0, stack_id: 7 }, randomly: false }], custom_names: [], cause: -1 }] }],
  text: { needs_translation: false, category: 'authored', type: 'chat', source_name: 'Redmin', message: 'hello', xuid: '', platform_chat_id: '', has_filtered_message: false },
  animate: { action_id: 'swing_arm', runtime_entity_id: 5n, data: 0, has_swing_source: false, hand: 'main_hand' },
  subchunk_request: { dimension: 0, origin: { x: 3, y: 0, z: -2 }, requests: [{ x: 0, y: -4, z: 0 }, { x: 0, y: 5, z: 0 }] },
  respawn: { position: { x: 0, y: 0, z: 0 }, state: 2, runtime_entity_id: 5n },
  player_action: { runtime_entity_id: 5n, action: 'respawn', position: { x: 0, y: 0, z: 0 }, result_position: { x: 0, y: 0, z: 0 }, face: -1 }
}
let fail = 0
for (const [k, v] of Object.entries(packets)) {
  const [name, params] = Array.isArray(v) ? v : [k, v]
  try {
    const buf = s.createPacketBuffer({ name, params })
    const back = d.parsePacketBuffer(buf).data
    if (back.name !== name) throw new Error('name mismatch ' + back.name)
    console.log('✔', k, buf.length + 'B')
  } catch (e) { fail++; console.log('✘', k, e.message.slice(0, 300)) }
}
process.exit(fail ? 1 : 0)

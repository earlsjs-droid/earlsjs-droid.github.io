// The mixing desk. Every sound the scene can ask for (a role), the path it takes, its trim in dB on top of
// the level its maker gave it, and the names in bank.json that may play it.
const on = (into, db, ...names) => ({ into, db, names }), row = (name, n) => Array.from({ length: n }, (_, i) => `${name}_${i + 1}`);

export const SOUNDS = {
  // body of the ship
  'hull.cruise': on('engine', -4, 'eng_cruise'),
  'hull.boost': on('engine', -4, 'eng_roar'),
  'hull.turbine': on('engine', -3, 'eng_turbine'),
  'hull.rattle': on('engine', -0.5, 'eng_rattle'),
  'hull.brake': on('engine', -1.5, 'brake_roar'),
  'hull.scrape': on('hull', -1, 'scrape'),
  'hull.moan': on('hull', 0, 'dock_moan'),
  'hull.throat': on('bus', 0, 'throat_tone'),
  'hull.rcs': on('hull', 5, ...row('rcs_tick', 6)),
  'hull.gas': on('hull', 2, ...row('rcs_burst', 4)),
  'hull.ignite': on('hull', 0, ...row('eng_ignite', 3)),
  'hull.spool': on('hull', -3, ...row('spool_up', 2)),
  'hull.unspool': on('hull', -2, ...row('spool_down', 2)),
  'hull.cutoff': on('hull', -5, ...row('eng_cutoff', 3)),
  'hull.door': on('hull', 4, ...row('door', 4)),
  'hull.latch': on('hull', -1, 'door_5', 'door_6'),
  'hull.groan': on('hull', 0, ...row('groan', 3)),
  'hull.knock': on('hull', -2, ...row('knock', 3)),
  'hull.hit': on('hull', 5, ...row('hit', 3)),
  'hull.pull': on('hull', 0, ...row('pull_rise', 3)),
  'hull.go': on('hull', 0, ...row('pull_go', 3)),
  'hull.tick': on('hull', 0, ...row('hull_tick', 5)),
  // the air and the machines round the pilot
  'cabin.air': { ...on('cabin', 2, 'cabin_bed'), wide: true },
  'cabin.pump': on('cabin', 0, 'pump'),
  'cabin.servo': on('cabin', 2, 'servo_loop'),
  'cabin.servo.start': on('cabin', 2, 'servo_start'),
  'cabin.servo.stop': on('cabin', 2, 'servo_stop'),
  'cabin.dish': on('cabin', 8, ...row('dish', 4)),
  'cabin.tick': on('cabin', 4, ...row('thermal', 10)),
  'cabin.relay': on('cabin', 5.5, ...row('relay', 8)),
  'cabin.relock': on(['cabin', 'hull'], 10, ...row('relay', 8)),
  'cabin.vent': on('cabin', -2, ...row('vent', 2)),
  'cabin.key': on('cabin', 1, ...row('key', 12)),
  'cabin.return': on('cabin', 1, ...row('key_end', 3)),
  // what the headset brings
  'headset.bed.A': { ...on('radio', -16.5, 'radio_bed_a'), double: true },
  'headset.bed.B': { ...on('radio', -14, 'radio_bed_b'), double: true },
  'headset.bed.C': on('radio', -2.5, 'radio_bed_c'),
  'headset.accent.A': on('radio', -9, 'radio_a_crackle_1', 'radio_a_crackle_2', 'radio_a_crackle_3', 'radio_a_rise_1', 'radio_a_rise_3', 'radio_a_swoop'),
  'headset.accent.B': on('radio', -9, 'radio_b_chorus', 'radio_b_hook_2', 'radio_b_whistler_1', 'radio_b_whistler_2'),
  'headset.accent.C': on('radio', -9, 'radio_c_ion_1', 'radio_c_ion_2', 'radio_c_whistler_1', 'radio_c_whistler_2'),
  'headset.storm.C': on('radio', -8, 'radio_c_crackle_1', 'radio_c_crackle_2'),
  'headset.tune.A': on('radio', -11, 'radio_tune_a'),
  'headset.tune.B': on('radio', -11, 'radio_tune_b'),
  'headset.tune.C': on('radio', -11, 'radio_tune_c'),
  'headset.floor': on('channel', 0, 'radio_floor'),
  'headset.static': on('onboard', -5, 'radio_static'),
  'headset.sunrise.C': on('onboard', -8, 'radio_c_shock', 'radio_bloom_2'),
  'headset.burst': on('onboard', -4, ...row('radio_burst', 3)),
  'headset.drop': on('onboard', -18, ...row('radio_drop', 6)),
  'headset.buzz': on('onboard', 0, 'lamp_buzz'),
  'headset.gate': on('onboard', 0, ...row('tel_gate', 4)),
  'headset.miss': on('onboard', 7, ...row('tel_miss', 2)),
  'headset.caution': on('onboard', 0, 'tel_caution'),
  'headset.ping': on('onboard', 2, ...row('tel_ping', 3)),
  'headset.echo': on('onboard', 2, ...row('tel_echo', 3)),
  'headset.lost': on('onboard', 2, 'tel_lost'),
  'headset.back': on('onboard', 2, 'tel_reacquire'),
  'headset.hail': on('onboard', 1, ...row('tel_xpdr', 3)),
  'headset.boot': on('onboard', 0, 'tel_boot'),
  'headset.arrive.A': on('onboard', 0, 'tel_relock_a'),
  'headset.arrive.B': on('onboard', 0, 'tel_relock_b'),
  'headset.arrive.C': on('onboard', 0, 'tel_relock_c'),
  'headset.data': on('onboard', 3, 'tel_burst_1', 'tel_burst_4', 'tel_idle_1', 'tel_idle_3'),
  'headset.idle.A': on('onboard', 5, 'tel_idle_a1', 'tel_idle_a2', 'tel_idle_a5', 'tel_idle_a6'),
  'headset.idle.B': on('onboard', 5, 'tel_idle_b1', 'tel_idle_b2', 'tel_idle_b3', 'tel_idle_b4', 'tel_idle_b5'),
  'headset.idle.C': on('onboard', 5, 'tel_idle_c2', 'tel_idle_c3', 'tel_idle_c4'),
  'headset.geiger.C': on('onboard', 8, ...row('tel_geiger', 8)),
};
export const PULL_LEAD = 1.9;                            // seconds into hull.pull at which the field is strongest
export const SPOOL = 1.5;                                // seconds into hull.spool at which the pump is at full speed and hull.turbine takes over

// Each place on the radio: level and speed of its voice, hiss, brightness in Hz, how many telemetry phrases it owes, seconds of rest
// between small signs of life, and what those may be (with weights).
export const PLACES = {
  A: { bed: 1, rate: 0.92, hiss: 0.035, tone: 2700, owed: 2, rest: [6, 10], idle: { 'headset.accent.A': 4, 'headset.idle.A': 4, 'headset.data': 1, 'cabin.relay': 1, 'hull.knock': 1, 'hull.groan': 1 } },
  B: { bed: 0.9, rate: 1, hiss: 0.025, tone: 3600, owed: 2, rest: [5, 9], idle: { 'headset.accent.B': 4, 'headset.idle.B': 5, 'headset.data': 1, 'cabin.relay': 1, 'hull.knock': 1 } },
  C: { bed: 0.7, rate: 0.86, hiss: 0.032, tone: 2100, owed: 1, rest: [6, 10], idle: { 'headset.accent.C': 4, 'headset.storm.C': 3, 'headset.idle.C': 2, 'hull.knock': 1, 'hull.groan': 2 } },
};

const ofPlace = (role) => /\.([ABC])$/.exec(role)?.[1], names = (fits) => Object.entries(SOUNDS).filter(([r]) => fits(r)).flatMap(([, d]) => d.names);
export const shared = () => names((r) => !ofPlace(r));
export const belonging = (place) => names((r) => ofPlace(r) === place);
// In the order in which they are missed: engine and hull, the radio set, the voices of these places, switches and motors, and the air last.
export const everything = (places) => [...names((r) => r.startsWith('hull')), ...names((r) => r.startsWith('headset') && !ofPlace(r)), ...places.flatMap(belonging), ...names((r) => r.startsWith('cabin') && r !== 'cabin.air'), ...SOUNDS['cabin.air'].names];

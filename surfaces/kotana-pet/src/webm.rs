//! 最小纯 Rust WebM (EBML) 解复用器：提取主 VP9 视频帧与 `BlockAdditional` Alpha 帧。

#[derive(Debug, Clone)]
pub struct WebmPacket {
    pub timestamp_ms: u64,
    pub color: Vec<u8>,
    pub alpha: Option<Vec<u8>>,
}

const ID_SEGMENT: u32 = 0x1853_8067;
const ID_INFO: u32 = 0x1549_A966;
const ID_TIMESTAMP_SCALE: u32 = 0x2AD7_B1;
const ID_CLUSTER: u32 = 0x1F43_B675;
const ID_TIMESTAMP: u32 = 0xE7;
const ID_SIMPLE_BLOCK: u32 = 0xA3;
const ID_BLOCK_GROUP: u32 = 0xA0;
const ID_BLOCK: u32 = 0xA1;
const ID_BLOCK_ADDITIONS: u32 = 0x75A1;
const ID_BLOCK_MORE: u32 = 0xA6;
const ID_BLOCK_ADD_ID: u32 = 0xEE;
const ID_BLOCK_ADDITIONAL: u32 = 0xA5;

/// 读取 EBML Element ID（保留前导标记位）。
fn read_id(data: &[u8], pos: &mut usize) -> Option<u32> {
    let first = *data.get(*pos)?;
    if first == 0 {
        return None;
    }
    let len = first.leading_zeros() as usize + 1;
    if len > 4 || *pos + len > data.len() {
        return None;
    }
    let mut id = 0u32;
    for i in 0..len {
        id = (id << 8) | data[*pos + i] as u32;
    }
    *pos += len;
    Some(id)
}

/// 读取 EBML VINT（去掉前导标记位）；未知长度返回 `None` 标志。
fn read_vint_value(data: &[u8], pos: &mut usize) -> Option<(Option<usize>, usize)> {
    let first = *data.get(*pos)?;
    if first == 0 {
        return None;
    }
    let len = first.leading_zeros() as usize + 1;
    if len > 8 || *pos + len > data.len() {
        return None;
    }
    let mask = 0xFFu8.checked_shr(len as u32).unwrap_or(0);
    let mut val = (first & mask) as u64;
    let mut all_ones = (first & mask) == mask;
    for i in 1..len {
        let b = data[*pos + i];
        if b != 0xFF {
            all_ones = false;
        }
        val = (val << 8) | b as u64;
    }
    *pos += len;
    if all_ones {
        Some((None, len))
    } else {
        Some((Some(val as usize), len))
    }
}

fn read_uint(slice: &[u8]) -> u64 {
    let mut v = 0u64;
    for &b in slice {
        v = (v << 8) | b as u64;
    }
    v
}

/// 解析 Block / SimpleBlock 载荷，返回 `(相对时间戳, 帧数据)`。
fn parse_block_payload(slice: &[u8]) -> Option<(i16, Vec<u8>)> {
    let mut pos = 0usize;
    let (_track, _len) = read_vint_value(slice, &mut pos)?;
    if pos + 3 > slice.len() {
        return None;
    }
    let rel_ts = i16::from_be_bytes([slice[pos], slice[pos + 1]]);
    let _flags = slice[pos + 2];
    pos += 3;
    Some((rel_ts, slice[pos..].to_vec()))
}

fn parse_block_additions(slice: &[u8]) -> Option<Vec<u8>> {
    let mut pos = 0usize;
    while pos < slice.len() {
        let id = read_id(slice, &mut pos)?;
        let (size_opt, _) = read_vint_value(slice, &mut pos)?;
        let end = match size_opt {
            Some(sz) => pos.checked_add(sz)?.min(slice.len()),
            None => slice.len(),
        };
        let body = &slice[pos..end];
        pos = end;

        if id == ID_BLOCK_MORE {
            let mut mpos = 0usize;
            let mut add_id = 1u64;
            let mut add_data: Option<Vec<u8>> = None;
            while mpos < body.len() {
                let Some(mid) = read_id(body, &mut mpos) else {
                    break;
                };
                let Some((msz, _)) = read_vint_value(body, &mut mpos) else {
                    break;
                };
                let mend = match msz {
                    Some(sz) => mpos.saturating_add(sz).min(body.len()),
                    None => body.len(),
                };
                let mbody = &body[mpos..mend];
                mpos = mend;
                match mid {
                    ID_BLOCK_ADD_ID => add_id = read_uint(mbody),
                    ID_BLOCK_ADDITIONAL => add_data = Some(mbody.to_vec()),
                    _ => {}
                }
            }
            if add_id == 1 {
                if let Some(alpha) = add_data {
                    return Some(alpha);
                }
            }
        }
    }
    None
}

fn parse_block_group(slice: &[u8], cluster_ts: u64, ts_scale_ns: u64) -> Option<WebmPacket> {
    let mut pos = 0usize;
    let mut color: Option<Vec<u8>> = None;
    let mut rel_ts: i16 = 0;
    let mut alpha: Option<Vec<u8>> = None;

    while pos < slice.len() {
        let id = read_id(slice, &mut pos)?;
        let (size_opt, _) = read_vint_value(slice, &mut pos)?;
        let end = match size_opt {
            Some(sz) => pos.checked_add(sz)?.min(slice.len()),
            None => slice.len(),
        };
        let body = &slice[pos..end];
        pos = end;

        match id {
            ID_BLOCK => {
                if let Some((rt, data)) = parse_block_payload(body) {
                    rel_ts = rt;
                    color = Some(data);
                }
            }
            ID_BLOCK_ADDITIONS => {
                if alpha.is_none() {
                    alpha = parse_block_additions(body);
                }
            }
            _ => {}
        }
    }

    let color = color?;
    let abs_ticks = (cluster_ts as i64 + rel_ts as i64).max(0) as u64;
    let timestamp_ms = abs_ticks.saturating_mul(ts_scale_ns) / 1_000_000;
    Some(WebmPacket {
        timestamp_ms,
        color,
        alpha,
    })
}

/// 从内存中的 `.webm` 字节解析全部视频包（含可选 VP9 Alpha 附加块）。
pub fn parse_webm_packets(data: &[u8]) -> Result<Vec<WebmPacket>, String> {
    let mut pos = 0usize;
    let mut ts_scale_ns = 1_000_000u64;
    let mut packets = Vec::new();

    while pos < data.len() {
        let Some(id) = read_id(data, &mut pos) else {
            break;
        };
        let Some((size_opt, _)) = read_vint_value(data, &mut pos) else {
            break;
        };
        let end = match size_opt {
            Some(sz) => pos.saturating_add(sz).min(data.len()),
            None => data.len(),
        };
        if id == ID_SEGMENT {
            parse_segment(&data[pos..end], &mut ts_scale_ns, &mut packets);
        }
        pos = end;
    }

    if packets.is_empty() {
        return Err("WebM 中未解析到任何视频帧".to_string());
    }
    Ok(packets)
}

fn parse_segment(data: &[u8], ts_scale_ns: &mut u64, packets: &mut Vec<WebmPacket>) {
    let mut pos = 0usize;
    while pos < data.len() {
        let Some(id) = read_id(data, &mut pos) else {
            break;
        };
        let Some((size_opt, _)) = read_vint_value(data, &mut pos) else {
            break;
        };
        let end = match size_opt {
            Some(sz) => pos.saturating_add(sz).min(data.len()),
            None => data.len(),
        };
        let body = &data[pos..end];
        pos = end;

        match id {
            ID_INFO => {
                let mut ipos = 0usize;
                while ipos < body.len() {
                    let Some(iid) = read_id(body, &mut ipos) else {
                        break;
                    };
                    let Some((isz, _)) = read_vint_value(body, &mut ipos) else {
                        break;
                    };
                    let iend = match isz {
                        Some(sz) => ipos.saturating_add(sz).min(body.len()),
                        None => body.len(),
                    };
                    if iid == ID_TIMESTAMP_SCALE {
                        let scale = read_uint(&body[ipos..iend]);
                        if scale > 0 {
                            *ts_scale_ns = scale;
                        }
                    }
                    ipos = iend;
                }
            }
            ID_CLUSTER => {
                let mut cpos = 0usize;
                let mut cluster_ts = 0u64;
                while cpos < body.len() {
                    let Some(cid) = read_id(body, &mut cpos) else {
                        break;
                    };
                    let Some((csz, _)) = read_vint_value(body, &mut cpos) else {
                        break;
                    };
                    let cend = match csz {
                        Some(sz) => cpos.saturating_add(sz).min(body.len()),
                        None => body.len(),
                    };
                    let cbody = &body[cpos..cend];
                    cpos = cend;

                    match cid {
                        ID_TIMESTAMP => cluster_ts = read_uint(cbody),
                        ID_SIMPLE_BLOCK => {
                            if let Some((rel_ts, color)) = parse_block_payload(cbody) {
                                let abs_ticks = (cluster_ts as i64 + rel_ts as i64).max(0) as u64;
                                let timestamp_ms =
                                    abs_ticks.saturating_mul(*ts_scale_ns) / 1_000_000;
                                packets.push(WebmPacket {
                                    timestamp_ms,
                                    color,
                                    alpha: None,
                                });
                            }
                        }
                        ID_BLOCK_GROUP => {
                            if let Some(pkt) = parse_block_group(cbody, cluster_ts, *ts_scale_ns) {
                                packets.push(pkt);
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ebml_block_group_with_alpha_addition() {
        // 手动拼装最小 Segment -> Cluster -> Timestamp(40) + BlockGroup(Block + BlockAdditions)
        let mut block_payload = vec![0x81, 0x00, 0x08, 0x00, 0xAA, 0xBB]; // track=1, rel_ts=8, flags=0, color=[AA,BB]
        let mut block_elem = vec![0xA1, 0x80 | block_payload.len() as u8];
        block_elem.append(&mut block_payload);

        let alpha_bytes = vec![0x11, 0x22, 0x33];
        let mut block_more = vec![0xEE, 0x81, 0x01, 0xA5, 0x80 | alpha_bytes.len() as u8];
        block_more.extend_from_slice(&alpha_bytes);
        let mut more_elem = vec![0xA6, 0x80 | block_more.len() as u8];
        more_elem.append(&mut block_more);
        let mut adds_elem = vec![0x75, 0xA1, 0x80 | more_elem.len() as u8];
        adds_elem.append(&mut more_elem);

        let mut group_body = Vec::new();
        group_body.append(&mut block_elem);
        group_body.append(&mut adds_elem);
        let mut group_elem = vec![0xA0, 0x80 | group_body.len() as u8];
        group_elem.append(&mut group_body);

        let mut cluster_body = vec![0xE7, 0x81, 40];
        cluster_body.append(&mut group_elem);
        let mut cluster_elem = vec![0x1F, 0x43, 0xB6, 0x75, 0x80 | cluster_body.len() as u8];
        cluster_elem.append(&mut cluster_body);

        let mut seg = vec![0x18, 0x53, 0x80, 0x67, 0x80 | cluster_elem.len() as u8];
        seg.append(&mut cluster_elem);

        let packets = parse_webm_packets(&seg).unwrap();
        assert_eq!(packets.len(), 1);
        assert_eq!(packets[0].timestamp_ms, 48);
        assert_eq!(packets[0].color, vec![0xAA, 0xBB]);
        assert_eq!(packets[0].alpha.as_deref(), Some(&[0x11, 0x22, 0x33][..]));
    }
}

//! Declare "no frame reordering" in the H.264 SPS.
//!
//! VideoToolbox emits a High-profile SPS with `pic_order_cnt_type` 0 and no
//! `bitstream_restriction` (no VUI at all, or a VUI with only a colour
//! description), even though the session is configured without frame
//! reordering (`AllowFrameReordering = false`, so no B-frames). A decoder that
//! sees no `bitstream_restriction` must assume the worst case: Chromium's hardware
//! decoder then holds 16 frames in its reorder queue, which cost ~300 ms of
//! latency on every frame and a visible hitch at every key frame (measured on
//! hardware). Appending a VUI that states the truth — zero reordered frames —
//! lets every consumer output each frame as soon as it is decoded.
//!
//! The rewrite is deliberately narrow: an SPS that already restricts the
//! bitstream, or carries HRD parameters, a scaling matrix or
//! `pic_order_cnt_type` 1, is returned unchanged, so anything this module does
//! not fully parse is passed through as VideoToolbox made it.

/// `nal` is one SPS NAL unit including its one-byte header and emulation
/// prevention bytes. Returns the rewritten NAL, or `None` to keep the input.
pub fn add_no_reorder_vui(nal: &[u8]) -> Option<Vec<u8>> {
    let (&header, escaped) = nal.split_first()?;
    if header & 0x1f != 7 {
        return None;
    }
    let rbsp = unescape(escaped);
    let mut r = BitReader {
        data: &rbsp,
        pos: 0,
    };

    let profile_idc = r.bits(8)?;
    r.bits(16)?; // constraint flags + reserved, level_idc
    r.ue()?; // seq_parameter_set_id
    if matches!(
        profile_idc,
        100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135
    ) {
        if r.ue()? == 3 {
            r.bits(1)?; // separate_colour_plane_flag
        }
        r.ue()?; // bit_depth_luma_minus8
        r.ue()?; // bit_depth_chroma_minus8
        r.bits(1)?; // qpprime_y_zero_transform_bypass_flag
        if r.bits(1)? != 0 {
            return None; // seq_scaling_matrix_present_flag: not parsed here
        }
    }
    r.ue()?; // log2_max_frame_num_minus4
    match r.ue()? {
        0 => {
            r.ue()?; // log2_max_pic_order_cnt_lsb_minus4
        }
        1 => return None,
        _ => {}
    }
    let max_num_ref_frames = r.ue()?;
    r.bits(1)?; // gaps_in_frame_num_value_allowed_flag
    r.ue()?; // pic_width_in_mbs_minus1
    r.ue()?; // pic_height_in_map_units_minus1
    if r.bits(1)? == 0 {
        r.bits(1)?; // mb_adaptive_frame_field_flag
    }
    r.bits(1)?; // direct_8x8_inference_flag
    if r.bits(1)? != 0 {
        for _ in 0..4 {
            r.ue()?; // frame_crop_*_offset
        }
    }
    let vui_position = r.pos;
    let restriction_position = if r.bits(1)? != 0 {
        Some(unrestricted_vui_end(&mut r)?)
    } else {
        None
    };

    let mut w = BitWriter::default();
    for bit in 0..restriction_position.unwrap_or(vui_position) {
        w.bit(rbsp[bit / 8] >> (7 - bit % 8) & 1);
    }
    if restriction_position.is_none() {
        w.bit(1); // vui_parameters_present_flag
        for _ in 0..8 {
            // aspect_ratio, overscan, video_signal_type, chroma_loc, timing,
            // nal_hrd and vcl_hrd present flags, pic_struct_present_flag
            w.bit(0);
        }
    }
    w.bit(1); // bitstream_restriction_flag
    w.bit(1); // motion_vectors_over_pic_boundaries_flag
    w.ue(0); // max_bytes_per_pic_denom
    w.ue(0); // max_bits_per_mb_denom
    w.ue(16); // log2_max_mv_length_horizontal
    w.ue(16); // log2_max_mv_length_vertical
    w.ue(0); // max_num_reorder_frames
    w.ue(max_num_ref_frames.max(1)); // max_dec_frame_buffering
    w.bit(1); // rbsp_stop_one_bit
    while w.len % 8 != 0 {
        w.bit(0);
    }

    let mut out = Vec::with_capacity(nal.len() + 8);
    out.push(header);
    escape_into(&w.bytes, &mut out);
    Some(out)
}

/// Reads a VUI from just after `vui_parameters_present_flag` and returns the
/// position of its `bitstream_restriction_flag`, or `None` when the VUI
/// already restricts the bitstream, carries HRD parameters, or does not end
/// in the RBSP trailing bits there.
fn unrestricted_vui_end(r: &mut BitReader) -> Option<usize> {
    if r.bits(1)? != 0 && r.bits(8)? == 255 {
        // aspect_ratio_info_present_flag, aspect_ratio_idc Extended_SAR
        r.bits(32)?; // sar_width, sar_height
    }
    if r.bits(1)? != 0 {
        r.bits(1)?; // overscan_appropriate_flag
    }
    if r.bits(1)? != 0 {
        r.bits(4)?; // video_format, video_full_range_flag
        if r.bits(1)? != 0 {
            r.bits(24)?; // colour_primaries, transfer, matrix_coefficients
        }
    }
    if r.bits(1)? != 0 {
        r.ue()?; // chroma_sample_loc_type_top_field
        r.ue()?; // chroma_sample_loc_type_bottom_field
    }
    if r.bits(1)? != 0 {
        r.bits(32)?; // num_units_in_tick
        r.bits(32)?; // time_scale
        r.bits(1)?; // fixed_frame_rate_flag
    }
    if r.bits(1)? != 0 || r.bits(1)? != 0 {
        return None; // nal/vcl_hrd_parameters_present_flag: not parsed here
    }
    r.bits(1)?; // pic_struct_present_flag
    let position = r.pos;
    if r.bits(1)? != 0 {
        return None; // bitstream_restriction_flag: the encoder's own statement
    }
    if r.bit()? != 1 {
        return None; // rbsp_stop_one_bit
    }
    while r.pos < r.data.len() * 8 {
        if r.bit()? != 0 {
            return None;
        }
    }
    Some(position)
}

fn unescape(escaped: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(escaped.len());
    let mut zeros = 0;
    for &byte in escaped {
        if zeros >= 2 && byte == 3 {
            zeros = 0;
            continue;
        }
        out.push(byte);
        zeros = if byte == 0 { zeros + 1 } else { 0 };
    }
    out
}

fn escape_into(rbsp: &[u8], out: &mut Vec<u8>) {
    let mut zeros = 0;
    for &byte in rbsp {
        if zeros >= 2 && byte <= 3 {
            out.push(3);
            zeros = 0;
        }
        out.push(byte);
        zeros = if byte == 0 { zeros + 1 } else { 0 };
    }
}

struct BitReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl BitReader<'_> {
    fn bit(&mut self) -> Option<u32> {
        let byte = *self.data.get(self.pos / 8)?;
        let bit = (byte >> (7 - self.pos % 8)) & 1;
        self.pos += 1;
        Some(u32::from(bit))
    }

    fn bits(&mut self, count: u32) -> Option<u32> {
        (0..count).try_fold(0u32, |value, _| Some((value << 1) | self.bit()?))
    }

    fn ue(&mut self) -> Option<u32> {
        let mut leading_zeros = 0;
        while self.bit()? == 0 {
            leading_zeros += 1;
            if leading_zeros > 31 {
                return None;
            }
        }
        Some((1u32 << leading_zeros) - 1 + self.bits(leading_zeros)?)
    }
}

#[derive(Default)]
struct BitWriter {
    bytes: Vec<u8>,
    len: usize,
}

impl BitWriter {
    fn bit(&mut self, bit: u8) {
        if self.len % 8 == 0 {
            self.bytes.push(0);
        }
        if bit != 0 {
            let last = self.bytes.len() - 1;
            self.bytes[last] |= 0x80 >> (self.len % 8);
        }
        self.len += 1;
    }

    fn ue(&mut self, value: u32) {
        let coded = u64::from(value) + 1;
        let width = 64 - coded.leading_zeros();
        for _ in 1..width {
            self.bit(0);
        }
        for shift in (0..width).rev() {
            self.bit(((coded >> shift) & 1) as u8);
        }
    }
}

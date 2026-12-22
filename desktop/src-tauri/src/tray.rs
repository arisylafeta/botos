//! The colored orb shared by the native tray on every desktop platform.

pub fn icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/64x64.png")
}

#[cfg(test)]
mod tests {
    use super::icon;
    use std::collections::BTreeSet;

    #[test]
    fn embedded_icon_has_complete_64px_rgba_pixels() {
        let image = icon();
        assert_eq!((image.width(), image.height()), (64, 64));
        assert_eq!(image.rgba().len(), 64 * 64 * 4);
    }

    #[test]
    fn icon_corners_match_uniform_background() {
        let image = icon();
        let corner = |x: usize, y: usize| {
            let o = (y * 64 + x) * 4;
            &image.rgba()[o..o + 4]
        };
        let top_left = corner(0, 0);
        for (x, y) in [(63, 0), (0, 63), (63, 63)] {
            assert_eq!(corner(x, y), top_left);
        }
    }

    #[test]
    fn orb_interior_is_visible_and_has_varied_colors() {
        let image = icon();
        let mut visible_colored = 0usize;
        let mut colors = BTreeSet::new();
        for y in 8..56 {
            for x in 8..56 {
                let offset = (y * 64 + x) * 4;
                let pixel = &image.rgba()[offset..offset + 4];
                if pixel[3] < 128 {
                    continue;
                }
                let channels = &pixel[..3];
                if channels.iter().max().unwrap() - channels.iter().min().unwrap() > 20 {
                    visible_colored += 1;
                    colors.insert([pixel[0], pixel[1], pixel[2]]);
                }
            }
        }
        assert!(
            visible_colored > 400,
            "the tray icon mark must contain visible colored pixels"
        );
        assert!(
            colors.len() >= 2,
            "the twin-blobs icon must retain both brand colors"
        );
    }
}

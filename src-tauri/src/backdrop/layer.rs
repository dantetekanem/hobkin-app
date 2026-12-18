//! A single desktop-only blur below the webviews. WindowServer can cache this surface independently
//! of the page's animation frames. Never scale, rasterize or filter the webviews themselves.

use objc2::{
    msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, Bool},
    sel,
};
use objc2_foundation::{NSArray, NSNumber, NSRect, NSString};

/// The scale is for the capture, not the radius. Keep more samples for narrower kernels.
fn sample_scale(radius: i32) -> Option<f64> {
    match radius {
        ..=0 => None,
        1..=5 => Some(1.0),
        6..=19 => Some(0.25),
        _ => Some(0.125),
    }
}

/// These are the private Core Animation primitives behind AppKit's translucent materials.
/// Check their signatures and filter inputs before use; if unavailable, keep the existing window blur.
fn desktop_layer(radius: i32) -> Option<Retained<AnyObject>> {
    let scale = sample_scale(radius)?;
    let backdrop = AnyClass::get(c"CABackdropLayer")?;
    let filters = AnyClass::get(c"CAFilter")?;
    backdrop.verify_sel::<(f64,), ()>(sel!(setScale:)).ok()?;
    backdrop
        .verify_sel::<(Bool,), ()>(sel!(setWindowServerAware:))
        .ok()?;
    filters
        .metaclass()
        .verify_sel::<(&NSString,), *mut AnyObject>(sel!(filterWithType:))
        .ok()?;
    // SAFETY: The checked factory returns a CAFilter. Use a new filter at each radius: changing a
    // filter after assignment need not invalidate the compositor's cached copy.
    unsafe {
        let filter: Option<Retained<AnyObject>> =
            msg_send![filters, filterWithType: &*NSString::from_str("gaussianBlur")];
        let filter = filter?;
        filter
            .class()
            .verify_sel::<(), *mut AnyObject>(sel!(inputKeys))
            .ok()?;
        let keys: Option<Retained<NSArray<NSString>>> = msg_send![&*filter, inputKeys];
        let keys = keys?;
        let radius_key = NSString::from_str("inputRadius");
        let edges_key = NSString::from_str("inputNormalizeEdges");
        if !keys.containsObject(&radius_key) || !keys.containsObject(&edges_key) {
            return None;
        }
        let _: () =
            msg_send![&*filter, setValue: &*NSNumber::new_i32(radius), forKey: &*radius_key];
        let _: () = msg_send![&*filter, setValue: &*NSNumber::new_bool(true), forKey: &*edges_key];

        let layer: Option<Retained<AnyObject>> = msg_send![backdrop, new];
        let layer = layer?;
        let _: () = msg_send![&*layer, setWindowServerAware: true];
        let _: () = msg_send![&*layer, setScale: scale];
        let _: () = msg_send![&*layer, setMasksToBounds: true];
        let _: () = msg_send![&*layer, setFilters: &*NSArray::from_retained_slice(&[filter])];
        Some(layer)
    }
}

/// Replace only our view, even when switching to Off or the fallback. AppKit owns its lifetime and
/// handles resizing. A layer-hosting view works even before Wry's parent has a backing layer.
pub(super) fn replace(window: &AnyObject, radius: i32) -> Option<()> {
    const SIZABLE: usize = 2 | 16; // NSViewWidthSizable | NSViewHeightSizable
    const BELOW: isize = -1; // NSWindowBelow
    let identifier = NSString::from_str("dev.hobkin.desktop-blur");
    // SAFETY: Both callers hold the live NSWindow on the main thread. Its direct children are NSViews;
    // the superview retains the host, which retains its layer. No pointers survive detachment.
    unsafe {
        let content: Option<Retained<AnyObject>> = msg_send![window, contentView];
        let content = content?;
        let children: Retained<NSArray<AnyObject>> = msg_send![&*content, subviews];
        let previous = children.iter().find(|view| {
            let name: Option<Retained<NSString>> = msg_send![&**view, identifier];
            name.as_deref() == Some(&*identifier)
        });
        if let Some(view) = previous {
            let _: () = msg_send![&*view, removeFromSuperview];
        }

        if radius == 0 {
            return None;
        }
        // A flattened window cannot sample other windows through a layer.
        window
            .class()
            .verify_sel::<(), Bool>(sel!(hostsLayersInWindowServer))
            .ok()?;
        let hosted: bool = msg_send![window, hostsLayersInWindowServer];
        if !hosted {
            return None;
        }
        let layer = desktop_layer(radius)?;
        let host: Retained<AnyObject> = msg_send![AnyClass::get(c"NSView")?, new];
        let bounds: NSRect = msg_send![&*content, bounds];
        let _: () = msg_send![&*host, setIdentifier: &*identifier];
        let _: () = msg_send![&*host, setFrame: bounds];
        let _: () = msg_send![&*host, setAutoresizingMask: SIZABLE];
        let _: () = msg_send![&*host, setLayer: &*layer];
        let _: () = msg_send![&*host, setWantsLayer: true];
        let _: () = msg_send![&*content, addSubview: &*host, positioned: BELOW, relativeTo: std::ptr::null::<AnyObject>()];
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_desktop_is_sampled_at_reduced_resolution() {
        assert_eq!(sample_scale(0), None);
        assert_eq!(sample_scale(1), Some(1.0));
        assert_eq!(sample_scale(6), Some(0.25));
        assert_eq!(sample_scale(12), Some(0.25));
        assert_eq!(sample_scale(20), Some(0.125));
    }

    #[test]
    fn desktop_filter_keeps_the_selected_radius_in_points() {
        objc2::rc::autoreleasepool(|_| {
            for radius in [6, 12, 20] {
                let layer = desktop_layer(radius).expect("a native backdrop on this Mac");
                // SAFETY: Only inspect the Core Animation layer and its Gaussian filter, not an AppKit view.
                unsafe {
                    let aware: bool = msg_send![&*layer, windowServerAware];
                    let scale: f64 = msg_send![&*layer, scale];
                    let filters: Retained<NSArray<AnyObject>> = msg_send![&*layer, filters];
                    assert!(aware);
                    assert_eq!(Some(scale), sample_scale(radius));
                    assert_eq!(filters.count(), 1);
                    let filter = filters.objectAtIndex(0);
                    let value: Retained<NSNumber> =
                        msg_send![&*filter, valueForKey: &*NSString::from_str("inputRadius")];
                    assert_eq!(value.as_i32(), radius);
                }
            }
            assert!(desktop_layer(0).is_none());
        });
    }
}

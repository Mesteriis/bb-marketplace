use imperium_core::forecast::*;
#[test]
fn conditional_triangle_and_loss() {
    assert_eq!(triangle([60000, 120000, 300000], 0), Some([153031, 234274]));
    assert_eq!(triangle([100000; 3], 0), Some([100000; 2]));
    assert_eq!(triangle([1000; 3], 2000), None);
    assert_eq!(triangle([0, 0, 10000], 5000), Some([1465, 3419]));
    assert_eq!(loss_tenths_ms(1, 0, 90), "1");
    assert_eq!(loss_tenths_ms(0, 9007199254740991, 90), "81064793292668919");
    assert_eq!(rank(&[], 0), None);
    let samples = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
    assert_eq!(rank(&samples, 0), Some(100));
    assert_eq!(rank(&samples, 100), Some(1000));
}

#[test]
fn delay_delta_requires_four_values() {
    let p = project(Model::Triple([60, 120, 300], true), Some(0));
    assert_eq!(p.delay_delta(8000, 0, 242274), Some([-8000, -8000]));
    assert_eq!(p.delay_delta(0, 8000, 242273), None);
    assert_eq!(p.delay_delta(8000, 0, 242273), None);
    assert_eq!(p.delay_delta(0, 0, 234274), Some([0, 0]));
}

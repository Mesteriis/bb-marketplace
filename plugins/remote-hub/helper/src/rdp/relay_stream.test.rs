use super::{wrap, Reader};

#[test]
fn handles_split_header_and_two_frames_in_one_read() {
    let mut reader = Reader::default();
    assert!(reader.push(&[0]).unwrap().is_empty());
    assert!(reader.push(&[2, 0, 1]).unwrap().is_empty());
    assert_eq!(
        reader.push(&[1, 0, 2, 0, 1, 9]).unwrap(),
        vec![vec![1, 1], vec![1, 9]]
    );
    assert_eq!(wrap(vec![1, 2]), vec![0, 2, 0, 1, 2]);
}

#[test]
fn refuses_an_oversized_length_before_buffering_data() {
    assert!(Reader::default().push(&[0, 1, 4]).is_err());
}

#[test]
fn invalid_prefix_does_not_leave_bytes_in_the_buffer() {
    let mut reader = Reader::default();
    assert!(reader.push(&[0, 1, 4]).is_err());
    assert_eq!(reader.push(&[0, 2, 0, 1, 1]).unwrap(), vec![vec![1, 1]]);
}

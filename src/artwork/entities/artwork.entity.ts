import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { User } from '../../user/entities/user.entity';

/** Feed에 공개한 작품. 작성자의 Meshy 모델(meshy/{userId}/{meshyTaskId}.*)을 가리킨다. */
@Entity('artworks')
@Unique(['userId', 'meshyTaskId'])
export class Artwork {
  @PrimaryGeneratedColumn({ type: 'bigint', name: 'artwork_id' })
  artworkId: string;

  @Column({ name: 'user_id', type: 'bigint' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ name: 'meshy_task_id', type: 'varchar', length: 64 })
  meshyTaskId: string;

  @Column({ type: 'varchar', length: 100 })
  title: string;

  @Column({ type: 'varchar', length: 1000, default: '' })
  description: string;

  /** 색 있는 GLB가 있어 컬러 출력할 수 있는지(공개할 때 확인). */
  @Column({ type: 'boolean', default: false })
  colored: boolean;

  @Column({ name: 'has_thumbnail', type: 'boolean', default: false })
  hasThumbnail: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
